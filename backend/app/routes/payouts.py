import json
import re
import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal, ROUND_HALF_UP
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Header, Request
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.audit import record_audit_event
from app.config import Settings
from app.dependencies import db_session
from app.errors import ApiException, ServiceUnavailable
from app.feature_schemas import PayoutBankAccountRequest, PayoutRequestBody
from app.payout_control import payout_processing_enabled
from app.paystack import (
    create_transfer_recipient,
    ensure_configured,
    initiate_transfer,
    list_nigerian_banks,
    resolve_bank_account,
    verify_transfer,
)
from app.routes.auth import WomanEarningsAccount, get_app_settings, require_csrf, verify_step_up_auth
from app.wallet import add_wallet_transaction, credit_wallet, debit_wallet, require_wallet_ready

router = APIRouter(tags=["payouts"])
DbSession = Annotated[Session, Depends(db_session)]
SettingsDependency = Annotated[Settings, Depends(get_app_settings)]
IDEMPOTENCY_KEY_PATTERN = re.compile(r"^[A-Za-z0-9._:-]{1,128}$")
MINIMUM_NET_PAYOUT_KOBO = 10_000
PAYOUT_DEDUCTION_IDS = {"vat", "transfer_fee", "app_fee", "other"}


def _now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


def _payout_response(row: Any) -> dict[str, str | int | float]:
    created_at = row["created_at"]
    net_amount_kobo = int(row["net_amount_kobo"])
    return {
        "id": str(row["id"]),
        "reference": str(row["reference"]),
        "amountNaira": float(Decimal(net_amount_kobo) / Decimal(100)),
        "status": str(row["status"]),
        "requestedAt": (
            created_at.isoformat() if isinstance(created_at, datetime) else str(created_at)
        ),
    }


def _calculate_payout_deductions(db: Session, gross_amount_kobo: int) -> tuple[int, int]:
    rows = db.execute(
        text("SELECT id, enabled, mode, value FROM payout_deduction_settings")
    ).mappings().all()
    if {str(row["id"]) for row in rows} != PAYOUT_DEDUCTION_IDS:
        raise ServiceUnavailable("Payout deduction settings are not configured.")

    total_deduction_kobo = 0
    for row in rows:
        if not bool(row["enabled"]):
            continue
        value = Decimal(str(row["value"]))
        if row["mode"] == "percentage":
            charge_kobo = (
                Decimal(gross_amount_kobo) * value / Decimal(100)
            ).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
        elif row["mode"] == "fixed":
            charge_kobo = (value * Decimal(100)).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
        else:
            raise ServiceUnavailable("Payout deduction settings are invalid.")
        total_deduction_kobo += int(charge_kobo)

    net_amount_kobo = gross_amount_kobo - total_deduction_kobo
    if net_amount_kobo < MINIMUM_NET_PAYOUT_KOBO:
        raise ApiException(
            "PAYOUT_NET_AMOUNT_TOO_SMALL",
            "Applicable payout charges leave less than the minimum ₦100 transfer. Request a larger amount or contact support.",
            400,
        )
    return net_amount_kobo, total_deduction_kobo


@router.get("/payout/banks")
def get_payout_banks(
    account: WomanEarningsAccount,
    db: DbSession,
    settings: SettingsDependency,
) -> list[dict[str, str]]:
    require_wallet_ready(account)
    banks = list_nigerian_banks(settings)
    return [
        {"code": str(bank["code"]), "name": str(bank["name"])}
        for bank in banks
        if bank.get("code") and bank.get("name")
    ]


@router.get("/payout/bank-account")
def get_payout_bank_account(
    account: WomanEarningsAccount,
    db: DbSession,
) -> dict[str, str] | None:
    require_wallet_ready(account)
    row = db.execute(
        text(
            """
            SELECT bank_name, account_name, account_last4
            FROM payout_bank_accounts
            WHERE account_id = :account_id
            """
        ),
        {"account_id": account.account_id},
    ).mappings().first()
    if row is None:
        return None
    return {
        "bankName": str(row["bank_name"]),
        "accountName": str(row["account_name"]),
        "accountNumberMasked": f"****{row['account_last4']}",
    }


@router.put(
    "/payout/bank-account",
    dependencies=[Depends(require_csrf)],
)
def save_payout_bank_account(
    body: PayoutBankAccountRequest,
    request: Request,
    account: WomanEarningsAccount,
    db: DbSession,
    settings: SettingsDependency,
) -> dict[str, str]:
    require_wallet_ready(account)
    ensure_configured(settings)
    verify_step_up_auth(
        db,
        request,
        account_id=account.account_id,
        current_password=body.current_password,
        mfa_code=body.mfa_code,
        settings=settings,
    )
    banks = list_nigerian_banks(settings)
    bank = next((item for item in banks if str(item.get("code")) == body.bank_code), None)
    if bank is None or not isinstance(bank.get("name"), str):
        raise ApiException("BANK_NOT_FOUND", "Choose a supported Nigerian bank.", 400)
    resolved = resolve_bank_account(
        settings,
        account_number=body.account_number,
        bank_code=body.bank_code,
    )
    account_name = str(resolved["account_name"]).strip()
    recipient_code = create_transfer_recipient(
        settings,
        account_name=account_name,
        account_number=body.account_number,
        bank_code=body.bank_code,
    )
    values = {
        "account_id": account.account_id,
        "recipient_code": recipient_code,
        "bank_code": body.bank_code,
        "bank_name": str(bank["name"])[:100],
        "account_name": account_name[:150],
        "account_last4": body.account_number[-4:],
        "now": _now(),
    }
    if db.get_bind().dialect.name == "sqlite":
        statement = """
            INSERT INTO payout_bank_accounts (
                account_id, recipient_code, bank_code, bank_name, account_name,
                account_last4, created_at, updated_at
            )
            VALUES (
                :account_id, :recipient_code, :bank_code, :bank_name, :account_name,
                :account_last4, :now, :now
            )
            ON CONFLICT(account_id) DO UPDATE SET
                recipient_code = excluded.recipient_code,
                bank_code = excluded.bank_code,
                bank_name = excluded.bank_name,
                account_name = excluded.account_name,
                account_last4 = excluded.account_last4,
                updated_at = excluded.updated_at
        """
    else:
        statement = """
            INSERT INTO payout_bank_accounts (
                account_id, recipient_code, bank_code, bank_name, account_name,
                account_last4, created_at, updated_at
            )
            VALUES (
                :account_id, :recipient_code, :bank_code, :bank_name, :account_name,
                :account_last4, :now, :now
            )
            ON DUPLICATE KEY UPDATE
                recipient_code = VALUES(recipient_code),
                bank_code = VALUES(bank_code),
                bank_name = VALUES(bank_name),
                account_name = VALUES(account_name),
                account_last4 = VALUES(account_last4),
                updated_at = VALUES(updated_at)
        """
    db.execute(text(statement), values)
    record_audit_event(
        db,
        request,
        event_type="payout.bank_account_saved",
        actor_type="user",
        actor_id=account.account_id,
        subject_account_id=account.account_id,
        outcome="success",
        metadata={"bankCode": body.bank_code, "accountLast4": body.account_number[-4:]},
    )
    db.commit()
    return {
        "bankName": str(bank["name"]),
        "accountName": account_name,
        "accountNumberMasked": f"****{body.account_number[-4:]}",
    }


@router.post("/payouts", status_code=201, dependencies=[Depends(require_csrf)])
def request_payout(
    body: PayoutRequestBody,
    request: Request,
    account: WomanEarningsAccount,
    db: DbSession,
    settings: SettingsDependency,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> dict[str, str | int | float]:
    require_wallet_ready(account)
    if not payout_processing_enabled(db, lock=True):
        raise ApiException(
            "PAYOUTS_PAUSED",
            "Payout processing is temporarily paused. Your wallet has not been debited.",
            503,
        )
    ensure_configured(settings)
    if not idempotency_key or not IDEMPOTENCY_KEY_PATTERN.fullmatch(idempotency_key):
        raise ApiException("IDEMPOTENCY_KEY_REQUIRED", "Provide a valid Idempotency-Key header.", 400)
    verify_step_up_auth(
        db,
        request,
        account_id=account.account_id,
        current_password=body.current_password,
        mfa_code=body.mfa_code,
        settings=settings,
    )

    existing = db.execute(
        text(
            """
            SELECT id, reference, amount_kobo, net_amount_kobo, status, created_at
            FROM payout_requests
            WHERE account_id = :account_id AND idempotency_key = :idempotency_key
            """
        ),
        {"account_id": account.account_id, "idempotency_key": idempotency_key},
    ).mappings().first()
    amount_kobo = body.amount_naira * 100
    if existing is not None:
        if int(existing["amount_kobo"]) != amount_kobo:
            raise ApiException(
                "IDEMPOTENCY_KEY_REUSED",
                "This Idempotency-Key was already used for a different payout.",
                409,
            )
        return _payout_response(existing)

    bank = db.execute(
        text(
            """
            SELECT recipient_code
            FROM payout_bank_accounts
            WHERE account_id = :account_id
            """
        ),
        {"account_id": account.account_id},
    ).scalar_one_or_none()
    if bank is None:
        raise ApiException("NO_BANK_ACCOUNT", "Save a verified bank account before requesting a payout.", 400)

    net_amount_kobo, deduction_amount_kobo = _calculate_payout_deductions(db, amount_kobo)
    payout_id = uuid.uuid4().hex
    transaction_id = uuid.uuid4().hex
    fee_transaction_id = uuid.uuid4().hex if deduction_amount_kobo else None
    reference = f"flingra_payout_{payout_id}"
    now = _now()
    try:
        db.execute(
            text(
                """
                INSERT INTO payout_requests (
                    id, account_id, idempotency_key, reference, recipient_code, amount_kobo,
                    net_amount_kobo, deduction_amount_kobo, wallet_transaction_id,
                    fee_wallet_transaction_id, status, created_at, updated_at
                )
                VALUES (
                    :id, :account_id, :idempotency_key, :reference, :recipient_code, :amount_kobo,
                    :net_amount_kobo, :deduction_amount_kobo, :wallet_transaction_id,
                    :fee_wallet_transaction_id, 'initiating', :now, :now
                )
                """
            ),
            {
                "id": payout_id,
                "account_id": account.account_id,
                "idempotency_key": idempotency_key,
                "reference": reference,
                "recipient_code": bank,
                "amount_kobo": amount_kobo,
                "net_amount_kobo": net_amount_kobo,
                "deduction_amount_kobo": deduction_amount_kobo,
                "wallet_transaction_id": transaction_id,
                "fee_wallet_transaction_id": fee_transaction_id,
                "now": now,
            },
        )
    except IntegrityError:
        db.rollback()
        existing = db.execute(
            text(
                """
                SELECT id, reference, amount_kobo, net_amount_kobo, status, created_at
                FROM payout_requests
                WHERE account_id = :account_id AND idempotency_key = :idempotency_key
                """
            ),
            {"account_id": account.account_id, "idempotency_key": idempotency_key},
        ).mappings().first()
        if existing is None:
            raise
        if int(existing["amount_kobo"]) != amount_kobo:
            raise ApiException(
                "IDEMPOTENCY_KEY_REUSED",
                "This Idempotency-Key was already used for a different payout.",
                409,
            )
        return _payout_response(existing)
    debit_wallet(
        db,
        account.account_id,
        amount_kobo,
        transaction_type="payout",
        description="Payout transfer to bank account",
        status="pending",
        transaction_id=transaction_id,
    )
    db.execute(
        text(
            """
            UPDATE wallet_transactions
            SET amount_kobo = :amount_kobo
            WHERE id = :transaction_id AND account_id = :account_id
            """
        ),
        {
            "amount_kobo": -net_amount_kobo,
            "transaction_id": transaction_id,
            "account_id": account.account_id,
        },
    )
    if deduction_amount_kobo:
        add_wallet_transaction(
            db,
            account.account_id,
            transaction_type="payout-fee",
            amount_kobo=-deduction_amount_kobo,
            description="Payout charges",
            status="pending",
            transaction_id=fee_transaction_id,
        )
    record_audit_event(
        db,
        request,
        event_type="payout.requested",
        actor_type="user",
        actor_id=account.account_id,
        subject_account_id=account.account_id,
        outcome="success",
        metadata={
            "payoutId": payout_id,
            "amountKobo": net_amount_kobo,
            "grossAmountKobo": amount_kobo,
            "deductionAmountKobo": deduction_amount_kobo,
        },
    )
    db.commit()

    if not payout_processing_enabled(db, lock=True):
        row = db.execute(
            text(
                """
                SELECT id, reference, amount_kobo, net_amount_kobo, status, created_at
                FROM payout_requests WHERE id = :id
                """
            ),
            {"id": payout_id},
        ).mappings().one()
        return _payout_response(row)

    transfer = initiate_transfer(
        settings,
        amount_kobo=net_amount_kobo,
        recipient_code=str(bank),
        reference=reference,
    )
    db.execute(
        text(
            """
            UPDATE payout_requests
            SET status = 'pending', transfer_code = :transfer_code, updated_at = :now
            WHERE id = :id AND status = 'initiating'
            """
        ),
        {"id": payout_id, "transfer_code": transfer.get("transfer_code"), "now": _now()},
    )
    db.commit()
    row = db.execute(
        text(
            """
            SELECT id, reference, amount_kobo, net_amount_kobo, status, created_at
            FROM payout_requests WHERE id = :id
            """
        ),
        {"id": payout_id},
    ).mappings().one()
    return _payout_response(row)


@router.get("/payouts")
def list_payouts(
    account: WomanEarningsAccount,
    db: DbSession,
) -> list[dict[str, str | int | float]]:
    rows = db.execute(
        text(
            """
            SELECT id, reference, amount_kobo, net_amount_kobo, status, created_at
            FROM payout_requests
            WHERE account_id = :account_id
            ORDER BY created_at DESC, id DESC
            LIMIT 100
            """
        ),
        {"account_id": account.account_id},
    ).mappings()
    return [_payout_response(row) for row in rows]


def settle_paystack_transfer(
    db: Session,
    request: Request | None,
    event_type: str,
    data: dict[str, Any],
) -> Literal["processed", "deferred", "ignored"]:
    reference = data.get("reference")
    if not isinstance(reference, str):
        return "ignored"
    if not payout_processing_enabled(db, lock=True):
        _defer_payout_webhook_event(db, reference, event_type, data)
        db.commit()
        return "deferred"
    suffix = " FOR UPDATE" if db.get_bind().dialect.name != "sqlite" else ""
    payout = db.execute(
        text(
            """
            SELECT id, account_id, amount_kobo, net_amount_kobo, deduction_amount_kobo,
                   wallet_transaction_id, fee_wallet_transaction_id, status
            FROM payout_requests WHERE reference = :reference
            """
            + suffix
        ),
        {"reference": reference},
    ).mappings().first()
    if payout is None:
        return "ignored"

    if event_type == "transfer.success":
        if payout["status"] != "pending" and payout["status"] != "initiating":
            return "ignored"
        status = "completed"
    elif event_type == "transfer.reversed":
        if payout["status"] in {"failed", "reversed"}:
            return "ignored"
        status = "reversed"
    elif event_type == "transfer.failed":
        if payout["status"] in {"completed", "failed", "reversed"}:
            return "ignored"
        status = "failed"
    else:
        return "ignored"

    now = _now()
    if status in {"failed", "reversed"}:
        credit_wallet(
            db,
            str(payout["account_id"]),
            int(payout["amount_kobo"]),
            transaction_type="payout-refund",
            description=f"Refund for payout {reference}",
        )
    db.execute(
        text(
            """
            UPDATE payout_requests
            SET status = :status, updated_at = :now
            WHERE id = :id AND status IN ('initiating', 'pending', 'completed')
            """
        ),
        {"id": payout["id"], "status": status, "now": now},
    )
    db.execute(
        text(
            """
            UPDATE wallet_transactions SET status = 'completed'
            WHERE id = :transaction_id AND account_id = :account_id
            """
        ),
        {
            "transaction_id": payout["wallet_transaction_id"],
            "account_id": payout["account_id"],
        },
    )
    if payout["fee_wallet_transaction_id"]:
        db.execute(
            text(
                """
                UPDATE wallet_transactions SET status = 'completed'
                WHERE id = :transaction_id AND account_id = :account_id
                """
            ),
            {
                "transaction_id": payout["fee_wallet_transaction_id"],
                "account_id": payout["account_id"],
            },
        )
    record_audit_event(
        db,
        request,
        event_type=f"payout.{status}",
        actor_type="system",
        actor_id=None,
        subject_account_id=str(payout["account_id"]),
        outcome="success",
        metadata={
            "reference": reference,
            "amountKobo": int(payout["net_amount_kobo"]),
            "grossAmountKobo": int(payout["amount_kobo"]),
            "deductionAmountKobo": int(payout["deduction_amount_kobo"]),
        },
    )
    db.commit()
    return "processed"


def _defer_payout_webhook_event(
    db: Session,
    reference: str,
    event_type: str,
    data: dict[str, Any],
) -> None:
    dialect = db.get_bind().dialect.name
    conflict_clause = (
        "ON CONFLICT(reference, event_type) DO NOTHING"
        if dialect == "sqlite"
        else "ON DUPLICATE KEY UPDATE event_type = VALUES(event_type)"
    )
    db.execute(
        text(
            f"""
            INSERT INTO payout_webhook_events (
                id, reference, event_type, payload, status, received_at
            )
            VALUES (:id, :reference, :event_type, :payload, 'pending', :received_at)
            {conflict_clause}
            """
        ),
        {
            "id": uuid.uuid4().hex,
            "reference": reference,
            "event_type": event_type,
            "payload": json.dumps(data, separators=(",", ":"), ensure_ascii=True),
            "received_at": _now(),
        },
    )


def process_deferred_payout_webhooks(
    db: Session,
    *,
    limit: int = 25,
) -> int:
    if limit < 1:
        raise ValueError("Payout webhook processing limit must be positive.")
    if not payout_processing_enabled(db, lock=True):
        return 0
    suffix = " FOR UPDATE SKIP LOCKED" if db.get_bind().dialect.name != "sqlite" else ""
    rows = db.execute(
        text(
            """
            SELECT id, reference, event_type, payload
            FROM payout_webhook_events
            WHERE status = 'pending'
            ORDER BY received_at, id
            LIMIT :limit
            """
            + suffix
        ),
        {"limit": limit},
    ).mappings().all()
    processed_count = 0
    for row in rows:
        payload = row["payload"]
        if isinstance(payload, str):
            payload = json.loads(payload)
        if not isinstance(payload, dict):
            raise ServiceUnavailable("A deferred payout webhook has invalid data.")
        outcome = settle_paystack_transfer(
            db,
            None,
            str(row["event_type"]),
            payload,
        )
        if outcome == "deferred":
            continue
        db.execute(
            text(
                """
                UPDATE payout_webhook_events
                SET status = :status, processed_at = :now
                WHERE id = :id AND status = 'pending'
                """
            ),
            {
                "status": "processed" if outcome == "processed" else "ignored",
                "now": _now(),
                "id": row["id"],
            },
        )
        db.commit()
        processed_count += 1
    return processed_count


def reconcile_initiating_payouts(
    db: Session,
    settings: Settings,
    *,
    limit: int = 25,
    min_age_minutes: int = 5,
) -> int:
    if not payout_processing_enabled(db, lock=True):
        return 0
    ensure_configured(settings)
    cutoff = _now() - timedelta(minutes=min_age_minutes)
    suffix = " FOR UPDATE SKIP LOCKED" if db.get_bind().dialect.name != "sqlite" else ""
    rows = db.execute(
        text(
            """
            SELECT id, account_id, reference, amount_kobo, net_amount_kobo, wallet_transaction_id,
                   fee_wallet_transaction_id
            FROM payout_requests
            WHERE status = 'initiating' AND created_at <= :cutoff
            ORDER BY created_at, id
            LIMIT :limit
            """
            + suffix
        ),
        {"cutoff": cutoff, "limit": limit},
    ).mappings().all()
    reconciled = 0
    for row in rows:
        if not payout_processing_enabled(db, lock=True):
            return reconciled
        reference = str(row["reference"])
        transfer = verify_transfer(settings, reference)
        now = _now()
        if transfer is None or str(transfer.get("status", "")).lower() in {"failed", "reversed", "abandoned"}:
            credit_wallet(
                db,
                str(row["account_id"]),
                int(row["amount_kobo"]),
                transaction_type="payout-refund",
                description=f"Refund for unconfirmed payout {reference}",
            )
            db.execute(
                text(
                    """
                    UPDATE payout_requests
                    SET status = 'failed', updated_at = :now
                    WHERE id = :id AND status = 'initiating'
                    """
                ),
                {"id": row["id"], "now": now},
            )
            db.execute(
                text(
                    """
                    UPDATE wallet_transactions SET status = 'completed'
                    WHERE id = :transaction_id AND account_id = :account_id
                    """
                ),
                {
                    "transaction_id": row["wallet_transaction_id"],
                    "account_id": row["account_id"],
                },
            )
            if row["fee_wallet_transaction_id"]:
                db.execute(
                    text(
                        """
                        UPDATE wallet_transactions SET status = 'completed'
                        WHERE id = :transaction_id AND account_id = :account_id
                        """
                    ),
                    {
                        "transaction_id": row["fee_wallet_transaction_id"],
                        "account_id": row["account_id"],
                    },
                )
            record_audit_event(
                db,
                None,
                event_type="payout.reconciled_failed",
                actor_type="system",
                actor_id=None,
                subject_account_id=str(row["account_id"]),
                outcome="success",
                metadata={"reference": reference, "amountKobo": int(row["amount_kobo"])},
            )
            db.commit()
            reconciled += 1
            continue

        remote_status = str(transfer.get("status", "")).lower()
        transfer_code = transfer.get("transfer_code")
        if remote_status == "success":
            db.execute(
                text(
                    """
                    UPDATE payout_requests
                    SET status = 'completed', transfer_code = COALESCE(:transfer_code, transfer_code), updated_at = :now
                    WHERE id = :id AND status = 'initiating'
                    """
                ),
                {"id": row["id"], "transfer_code": transfer_code, "now": now},
            )
            db.execute(
                text(
                    """
                    UPDATE wallet_transactions SET status = 'completed'
                    WHERE id = :transaction_id AND account_id = :account_id
                    """
                ),
                {
                    "transaction_id": row["wallet_transaction_id"],
                    "account_id": row["account_id"],
                },
            )
            if row["fee_wallet_transaction_id"]:
                db.execute(
                    text(
                        """
                        UPDATE wallet_transactions SET status = 'completed'
                        WHERE id = :transaction_id AND account_id = :account_id
                        """
                    ),
                    {
                        "transaction_id": row["fee_wallet_transaction_id"],
                        "account_id": row["account_id"],
                    },
                )
        else:
            db.execute(
                text(
                    """
                    UPDATE payout_requests
                    SET status = 'pending', transfer_code = COALESCE(:transfer_code, transfer_code), updated_at = :now
                    WHERE id = :id AND status = 'initiating'
                    """
                ),
                {"id": row["id"], "transfer_code": transfer_code, "now": now},
            )
        db.commit()
        reconciled += 1
    return reconciled
