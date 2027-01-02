from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.audit import record_audit_event
from app.dependencies import db_session
from app.errors import ApiException
from app.feature_schemas import MeetupPaymentAdminReleaseRequest, MeetupPaymentResolutionRequest
from app.realtime import enqueue_realtime_event
from app.routes.admin import AdminAccount, require_admin_csrf, require_admin_roles
from app.wallet import credit_wallet

router = APIRouter(prefix="/admin/meetup-payments", tags=["admin", "meetup-payments"])
DbSession = Annotated[Session, Depends(db_session)]
SuperAdmin = Annotated[AdminAccount, Depends(require_admin_roles("super_admin"))]


def _now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


def _format_datetime(value: datetime | str | None) -> str | None:
    if value is None:
        return None
    parsed = datetime.fromisoformat(value) if isinstance(value, str) else value
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed.isoformat()


@router.get("/disputes")
def list_meetup_payment_disputes(
    admin: SuperAdmin,
    db: DbSession,
    limit: int = 50,
) -> dict[str, list[dict[str, Any]]]:
    if limit < 1 or limit > 100:
        raise ApiException("INVALID_LIMIT", "Limit must be between 1 and 100.", 400)
    rows = db.execute(
        text(
            """
            SELECT payment.id, payment.thread_id, payment.payer_id, payment.recipient_id,
                   payment.payer_name, payment.recipient_name, payment.amount_kobo,
                   payment.dispute_reason, payment.dispute_opened_by, payment.created_at,
                   payment.updated_at, payment.payer_confirmed_at, payment.recipient_confirmed_at,
                   schedule.scheduled_at, schedule.venue
            FROM meetup_payments AS payment
            LEFT JOIN meetup_payment_schedules AS schedule
              ON schedule.payment_id = payment.id AND schedule.status = 'confirmed'
            WHERE payment.status = 'disputed'
            ORDER BY payment.updated_at, payment.id
            LIMIT :limit
            """
        ),
        {"limit": limit},
    ).mappings()
    return {
        "items": [
            {
                "id": str(row["id"]),
                "threadId": str(row["thread_id"]),
                "payerId": str(row["payer_id"]),
                "payerName": str(row["payer_name"]),
                "recipientId": str(row["recipient_id"]),
                "recipientName": str(row["recipient_name"]),
                "amountNaira": int(row["amount_kobo"]) // 100,
                "reason": str(row["dispute_reason"] or ""),
                "openedBy": str(row["dispute_opened_by"] or ""),
                "createdAt": _format_datetime(row["created_at"]),
                "updatedAt": _format_datetime(row["updated_at"]),
                "payerConfirmedAt": _format_datetime(row["payer_confirmed_at"]),
                "recipientConfirmedAt": _format_datetime(row["recipient_confirmed_at"]),
                "scheduledAt": _format_datetime(row["scheduled_at"]),
                "venue": row["venue"],
            }
            for row in rows
        ]
    }


@router.get("/ready-for-release")
def list_meetup_payments_ready_for_release(
    admin: SuperAdmin,
    db: DbSession,
    limit: int = 50,
) -> dict[str, list[dict[str, Any]]]:
    if limit < 1 or limit > 100:
        raise ApiException("INVALID_LIMIT", "Limit must be between 1 and 100.", 400)
    rows = db.execute(
        text(
            """
            SELECT payment.id, payment.payer_name, payment.recipient_name, payment.amount_kobo,
                   payment.created_at, payment.payer_confirmed_at, payment.recipient_confirmed_at,
                   schedule.scheduled_at, schedule.venue
            FROM meetup_payments AS payment
            JOIN meetup_payment_schedules AS schedule
              ON schedule.payment_id = payment.id AND schedule.status = 'confirmed'
            WHERE payment.status = 'held'
              AND payment.payer_confirmed_at IS NOT NULL
              AND payment.recipient_confirmed_at IS NOT NULL
            ORDER BY payment.updated_at, payment.id
            LIMIT :limit
            """
        ),
        {"limit": limit},
    ).mappings()

    return {
        "items": [
            {
                "id": str(row["id"]),
                "payerName": str(row["payer_name"]),
                "recipientName": str(row["recipient_name"]),
                "amountNaira": int(row["amount_kobo"]) // 100,
                "createdAt": _format_datetime(row["created_at"]),
                "payerConfirmedAt": _format_datetime(row["payer_confirmed_at"]),
                "recipientConfirmedAt": _format_datetime(row["recipient_confirmed_at"]),
                "scheduledAt": _format_datetime(row["scheduled_at"]),
                "venue": str(row["venue"]),
            }
            for row in rows
        ]
    }


@router.post(
    "/{payment_id}/release",
    dependencies=[Depends(require_admin_csrf)],
)
def release_confirmed_meetup_payment(
    payment_id: str,
    body: MeetupPaymentAdminReleaseRequest,
    request: Request,
    admin: SuperAdmin,
    db: DbSession,
) -> dict[str, str]:
    suffix = " FOR UPDATE" if db.get_bind().dialect.name != "sqlite" else ""
    payment = db.execute(
        text(
            """
            SELECT payer_id, recipient_id, payer_name, recipient_name, amount_kobo,
                   status, created_at, payer_confirmed_at, recipient_confirmed_at
            FROM meetup_payments WHERE id = :id
            """
            + suffix
        ),
        {"id": payment_id},
    ).mappings().first()
    if payment is None:
        raise ApiException("PAYMENT_NOT_FOUND", "This meetup payment is unavailable.", 404)
    if payment["status"] != "held":
        raise ApiException("PAYMENT_NOT_HELD", "Only held meetup payments can be released.", 409)
    if payment["payer_confirmed_at"] is None or payment["recipient_confirmed_at"] is None:
        raise ApiException(
            "BOTH_CONFIRMATIONS_REQUIRED",
            "Both participants must confirm the meetup before funds can be released.",
            409,
        )

    reason = body.reason.strip()
    if not reason:
        raise ApiException("INVALID_RELEASE_REASON", "Add the reason for this release.", 400)
    payer_id = str(payment["payer_id"])
    recipient_id = str(payment["recipient_id"])
    amount_kobo = int(payment["amount_kobo"])
    now = _now()
    updated = db.execute(
        text(
            """
            UPDATE meetup_payments
            SET status = 'released', resolution_reason = :reason,
                resolved_by_admin_id = :admin_id, resolved_at = :now, updated_at = :now
            WHERE id = :id AND status = 'held'
              AND payer_confirmed_at IS NOT NULL
              AND recipient_confirmed_at IS NOT NULL
            """
        ),
        {"id": payment_id, "reason": reason, "admin_id": admin.admin_id, "now": now},
    )
    if updated.rowcount != 1:
        raise ApiException(
            "PAYMENT_NOT_READY_FOR_RELEASE",
            "This meetup payment is no longer ready for release.",
            409,
        )

    credit_wallet(
        db,
        recipient_id,
        amount_kobo,
        transaction_type="meetup-payment-released",
        description="Meetup payment released by admin after both confirmations",
    )
    record_audit_event(
        db,
        request,
        event_type="meetup_payment.admin_released",
        actor_type="admin",
        actor_id=admin.admin_id,
        subject_account_id=recipient_id,
        outcome="success",
        metadata={"paymentId": payment_id, "amountKobo": amount_kobo, "reason": reason},
    )
    event = {
        "id": payment_id,
        "fromId": payer_id,
        "fromName": str(payment["payer_name"]),
        "toId": recipient_id,
        "toName": str(payment["recipient_name"]),
        "amountNaira": amount_kobo // 100,
        "status": "released",
        "createdAt": payment["created_at"].isoformat()
        if isinstance(payment["created_at"], datetime)
        else str(payment["created_at"]),
        "resolvedAt": now.isoformat(),
        "payerConfirmedAt": payment["payer_confirmed_at"].isoformat()
        if isinstance(payment["payer_confirmed_at"], datetime)
        else str(payment["payer_confirmed_at"]),
        "recipientConfirmedAt": payment["recipient_confirmed_at"].isoformat()
        if isinstance(payment["recipient_confirmed_at"], datetime)
        else str(payment["recipient_confirmed_at"]),
    }
    for recipient_account_id in {payer_id, recipient_id}:
        enqueue_realtime_event(
            db,
            recipient_account_id,
            "meetup_payment.updated",
            event,
        )
    db.commit()
    return {"id": payment_id, "status": "released"}


@router.post(
    "/{payment_id}/resolve",
    dependencies=[Depends(require_admin_csrf)],
)
def resolve_meetup_payment_dispute(
    payment_id: str,
    body: MeetupPaymentResolutionRequest,
    request: Request,
    admin: SuperAdmin,
    db: DbSession,
) -> dict[str, str]:
    suffix = " FOR UPDATE" if db.get_bind().dialect.name != "sqlite" else ""
    payment = db.execute(
        text(
            """
            SELECT payer_id, recipient_id, payer_name, recipient_name,
                   amount_kobo, created_at, status
            FROM meetup_payments WHERE id = :id
            """
            + suffix
        ),
        {"id": payment_id},
    ).mappings().first()
    if payment is None:
        raise ApiException("PAYMENT_NOT_FOUND", "This meetup payment is unavailable.", 404)
    if payment["status"] != "disputed":
        raise ApiException("PAYMENT_NOT_DISPUTED", "Only disputed payments can be resolved.", 409)

    reason = body.reason.strip()
    if not reason:
        raise ApiException("INVALID_RESOLUTION_REASON", "Add the reason for this resolution.", 400)
    recipient_id = str(payment["recipient_id"])
    payer_id = str(payment["payer_id"])
    amount_kobo = int(payment["amount_kobo"])
    recipient = body.resolution == "release"
    credit_wallet(
        db,
        recipient_id if recipient else payer_id,
        amount_kobo,
        transaction_type=(
            "meetup-payment-released" if recipient else "meetup-payment-refunded"
        ),
        description=(
            "Disputed meetup payment released by admin"
            if recipient
            else "Disputed meetup payment refunded by admin"
        ),
    )
    status = "released" if recipient else "refunded"
    now = _now()
    db.execute(
        text(
            """
            UPDATE meetup_payments
            SET status = :status, resolution_reason = :reason,
                resolved_by_admin_id = :admin_id, resolved_at = :now, updated_at = :now
            WHERE id = :id AND status = 'disputed'
            """
        ),
        {
            "id": payment_id,
            "status": status,
            "reason": reason,
            "admin_id": admin.admin_id,
            "now": now,
        },
    )
    record_audit_event(
        db,
        request,
        event_type=f"meetup_payment.dispute_{status}",
        actor_type="admin",
        actor_id=admin.admin_id,
        subject_account_id=recipient_id,
        outcome="success",
        metadata={"paymentId": payment_id, "reason": reason},
    )
    event = {
        "id": payment_id,
        "fromId": payer_id,
        "fromName": str(payment["payer_name"]),
        "toId": recipient_id,
        "toName": str(payment["recipient_name"]),
        "amountNaira": amount_kobo // 100,
        "status": status,
        "createdAt": payment["created_at"].isoformat()
        if isinstance(payment["created_at"], datetime)
        else str(payment["created_at"]),
        "resolvedAt": now.isoformat(),
    }
    for recipient_account_id in {payer_id, recipient_id}:
        enqueue_realtime_event(
            db,
            recipient_account_id,
            "meetup_payment.updated",
            event,
        )
    db.commit()
    return {"id": payment_id, "status": status}
