import hashlib
import hmac
import json

import httpx
from pydantic import SecretStr
from sqlalchemy import text

from app import paystack
from app.dependencies import db_session
from test_admin_audit import admin_login, seed_admin
from test_discovery import _create_viewer


SECRET = "sk_test_paystack"


def _session(client):
    generator = client.app.dependency_overrides[db_session]()
    return next(generator), generator


def _create_woman_viewer(client, monkeypatch) -> str:
    account_id = _create_viewer(client, monkeypatch)
    db, generator = _session(client)
    try:
        db.execute(
            text("UPDATE accounts SET gender = 'woman' WHERE id = :account_id"),
            {"account_id": account_id},
        )
        db.execute(
            text("UPDATE profiles SET identity = 'woman' WHERE account_id = :account_id"),
            {"account_id": account_id},
        )
        db.execute(
            text("UPDATE payout_processing_control SET enabled = TRUE, reason = NULL WHERE id = 1")
        )
        db.commit()
    finally:
        generator.close()
    return account_id


def test_man_accounts_cannot_access_payouts_or_redeem_gifts(api_client, monkeypatch) -> None:
    client, _ = api_client
    account_id = _create_viewer(client, monkeypatch)
    db, generator = _session(client)
    try:
        db.execute(
            text("UPDATE accounts SET gender = 'man' WHERE id = :account_id"),
            {"account_id": account_id},
        )
        db.commit()
    finally:
        generator.close()

    csrf = client.cookies["flingra_csrf"]
    responses = [
        client.get("/payout/banks"),
        client.get("/payout/bank-account"),
        client.get("/payouts"),
        client.put(
            "/payout/bank-account",
            headers={"X-CSRF-Token": csrf},
            json={
                "accountNumber": "0123456789",
                "bankCode": "058",
                "currentPassword": "secure-password-123",
            },
        ),
        client.post(
            "/payouts",
            headers={"X-CSRF-Token": csrf, "Idempotency-Key": "men-payout-blocked"},
            json={"amountNaira": 1000, "currentPassword": "secure-password-123"},
        ),
        client.post("/wallet/gifts/redeem-all", headers={"X-CSRF-Token": csrf}),
        client.post("/wallet/gifts/not-owned/redeem", headers={"X-CSRF-Token": csrf}),
    ]

    assert all(response.status_code == 403 for response in responses)
    assert all(response.json()["error"]["code"] == "WOMEN_ONLY_EARNINGS" for response in responses)


def test_payout_rejects_amount_below_minimum(api_client, monkeypatch) -> None:
    client, _ = api_client
    _create_woman_viewer(client, monkeypatch)
    response = client.post(
        "/payouts",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"], "Idempotency-Key": "payout-too-small"},
        json={"amountNaira": 99, "currentPassword": "secure-password-123"},
    )
    assert response.status_code == 422


def test_payout_requests_are_blocked_while_processing_is_paused(api_client, monkeypatch) -> None:
    client, _ = api_client
    account_id = _create_woman_viewer(client, monkeypatch)
    db, generator = _session(client)
    try:
        db.execute(
            text(
                """
                UPDATE payout_processing_control
                SET enabled = FALSE, reason = 'Emergency payout review'
                WHERE id = 1
                """
            )
        )
        db.commit()
    finally:
        generator.close()

    response = client.post(
        "/payouts",
        headers={
            "X-CSRF-Token": client.cookies["flingra_csrf"],
            "Idempotency-Key": "payout-paused-001",
        },
        json={"amountNaira": 1000, "currentPassword": "secure-password-123"},
    )

    assert response.status_code == 503
    assert response.json()["error"]["code"] == "PAYOUTS_PAUSED"
    db, generator = _session(client)
    try:
        assert db.execute(text("SELECT COUNT(*) FROM payout_requests")).scalar_one() == 0
        assert db.execute(
            text("SELECT balance_kobo FROM wallet_accounts WHERE account_id = :id"),
            {"id": account_id},
        ).scalar_one_or_none() is None
    finally:
        generator.close()


def test_paystack_payout_saves_only_masked_bank_details_and_refunds_failed_transfer(
    api_client, monkeypatch
) -> None:
    client, _ = api_client
    account_id = _create_woman_viewer(client, monkeypatch)
    client.app.state.settings.payment_provider = "paystack"
    client.app.state.settings.paystack_secret_key = SecretStr(SECRET)
    requests: list[httpx.Request] = []

    def handle(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.url.path == "/bank":
            data = [{"code": "058", "name": "Guaranty Trust Bank"}]
        elif request.url.path == "/bank/resolve":
            data = {"account_name": "Test Customer", "account_number": "0123456789"}
        elif request.url.path == "/transferrecipient":
            data = {"recipient_code": "RCP_test"}
        elif request.url.path == "/transfer":
            data = {
                "reference": json.loads(request.content)["reference"],
                "transfer_code": "TRF_test",
                "status": "pending",
            }
        else:
            raise AssertionError(f"Unexpected Paystack request: {request.url.path}")
        return httpx.Response(200, json={"status": True, "data": data})

    transport = httpx.MockTransport(handle)
    original_client = httpx.Client
    monkeypatch.setattr(
        paystack.httpx,
        "Client",
        lambda **kwargs: original_client(transport=transport, **kwargs),
    )
    csrf = client.cookies["flingra_csrf"]
    bank_response = client.put(
        "/payout/bank-account",
        headers={"X-CSRF-Token": csrf},
        json={"accountNumber": "0123456789", "bankCode": "058", "currentPassword": "secure-password-123"},
    )
    assert bank_response.status_code == 200
    assert bank_response.json()["accountNumberMasked"] == "****6789"

    db, generator = _session(client)
    try:
        db.execute(
            text(
                "INSERT INTO wallet_accounts (account_id, balance_kobo) VALUES (:id, 300000)"
            ),
            {"id": account_id},
        )
        db.commit()
    finally:
        generator.close()

    headers = {"X-CSRF-Token": csrf, "Idempotency-Key": "payout-test-001"}
    first = client.post("/payouts", headers=headers, json={"amountNaira": 1500, "currentPassword": "secure-password-123"})
    duplicate = client.post("/payouts", headers=headers, json={"amountNaira": 1500, "currentPassword": "secure-password-123"})
    mismatched_retry = client.post(
        "/payouts",
        headers=headers,
        json={"amountNaira": 1600, "currentPassword": "secure-password-123"},
    )
    assert first.status_code == 201
    assert duplicate.status_code == 201
    assert duplicate.json()["reference"] == first.json()["reference"]
    assert mismatched_retry.status_code == 409
    assert first.json()["status"] == "pending"
    assert len([item for item in requests if item.url.path == "/transfer"]) == 1
    assert client.get("/wallet/balance").json()["balanceNaira"] == 1500

    bank = client.get("/payout/bank-account").json()
    assert bank["accountNumberMasked"] == "****6789"
    db, generator = _session(client)
    try:
        saved = db.execute(
            text(
                "SELECT recipient_code, account_last4 FROM payout_bank_accounts "
                "WHERE account_id = :account_id"
            ),
            {"account_id": account_id},
        ).one()
        assert saved.recipient_code == "RCP_test"
        assert saved.account_last4 == "6789"
    finally:
        generator.close()

    webhook = json.dumps(
        {
            "event": "transfer.failed",
            "data": {"reference": first.json()["reference"], "status": "failed"},
        },
        separators=(",", ":"),
    ).encode()
    signature = hmac.new(SECRET.encode(), webhook, hashlib.sha512).hexdigest()
    webhook_headers = {"content-type": "application/json", "x-paystack-signature": signature}

    db, generator = _session(client)
    try:
        db.execute(
            text(
                """
                UPDATE payout_processing_control
                SET enabled = FALSE, reason = 'Emergency payout review'
                WHERE id = 1
                """
            )
        )
        db.commit()
    finally:
        generator.close()

    failed = client.post("/webhooks/paystack", content=webhook, headers=webhook_headers)
    duplicate_failure = client.post("/webhooks/paystack", content=webhook, headers=webhook_headers)

    assert failed.status_code == 200
    assert failed.json() == {"status": "deferred"}
    assert duplicate_failure.json() == {"status": "deferred"}
    assert client.get("/wallet/balance").json()["balanceNaira"] == 1500

    db, generator = _session(client)
    try:
        assert db.execute(
            text("SELECT COUNT(*) FROM payout_webhook_events WHERE status = 'pending'")
        ).scalar_one() == 1
        db.execute(
            text("UPDATE payout_processing_control SET enabled = TRUE, reason = NULL WHERE id = 1")
        )
        db.commit()
        from app.routes.payouts import process_deferred_payout_webhooks

        assert process_deferred_payout_webhooks(db) == 1
    finally:
        generator.close()

    duplicate_failure = client.post("/webhooks/paystack", content=webhook, headers=webhook_headers)
    assert duplicate_failure.json() == {"status": "ignored"}
    assert client.get("/wallet/balance").json()["balanceNaira"] == 3000
    assert [item["type"] for item in client.get("/wallet/transactions").json()] == [
        "payout-refund",
        "payout",
    ]


def test_photo_post_pricing_is_finance_managed_and_bounded(api_client) -> None:
    client, _ = api_client
    admin_id = seed_admin(client, "photo-pricing@example.test")
    assert admin_login(client, "photo-pricing@example.test").status_code == 200
    csrf = {"X-CSRF-Token": client.cookies["flingra_admin_csrf"]}
    assert client.get("/admin/photo-post-pricing").status_code == 403
    db, generator = _session(client)
    try:
        db.execute(
            text("UPDATE admin_users SET permissions = :permissions WHERE id = :id"),
            {"permissions": json.dumps(["finance_manage"]), "id": admin_id},
        )
        db.commit()
    finally:
        generator.close()

    initial = client.get("/admin/photo-post-pricing")
    assert initial.status_code == 200
    assert initial.json() == {"minPriceNaira": 1, "maxPriceNaira": 1_000_000}
    updated = client.put(
        "/admin/photo-post-pricing",
        headers=csrf,
        json={"minPriceNaira": 250, "maxPriceNaira": 25000},
    )
    assert updated.status_code == 200
    assert updated.json() == {"minPriceNaira": 250, "maxPriceNaira": 25000}
    invalid = client.put(
        "/admin/photo-post-pricing",
        headers=csrf,
        json={"minPriceNaira": 300, "maxPriceNaira": 299},
    )
    assert invalid.status_code == 422
    assert client.get("/posts/photo-pricing").json() == {
        "minPriceNaira": 250,
        "maxPriceNaira": 25000,
    }


def test_finance_managed_deductions_apply_net_payout_and_refund_gross(
    api_client, monkeypatch
) -> None:
    client, _ = api_client
    account_id = _create_woman_viewer(client, monkeypatch)
    admin_id = seed_admin(client, "finance@example.test")
    db, generator = _session(client)
    try:
        db.execute(
            text("INSERT INTO wallet_accounts (account_id, balance_kobo) VALUES (:id, 150000)"),
            {"id": account_id},
        )
        db.execute(
            text(
                """
                INSERT INTO payout_bank_accounts (
                    account_id, recipient_code, bank_code, bank_name,
                    account_name, account_last4
                )
                VALUES (:account_id, 'RCP_net_test', '058', 'Test Bank', 'Test Customer', '6789')
                """
            ),
            {"account_id": account_id},
        )
        db.commit()
    finally:
        generator.close()

    assert admin_login(client, "finance@example.test").status_code == 200
    admin_csrf = {"X-CSRF-Token": client.cookies["flingra_admin_csrf"]}
    denied = client.get("/admin/payout-deductions")
    assert denied.status_code == 403
    db, generator = _session(client)
    try:
        db.execute(
            text("UPDATE admin_users SET permissions = :permissions WHERE id = :id"),
            {"permissions": json.dumps(["finance_manage"]), "id": admin_id},
        )
        db.commit()
    finally:
        generator.close()
    initial = client.get("/admin/payout-deductions")
    assert initial.status_code == 200
    assert all(not charge["enabled"] and charge["value"] == 0 for charge in initial.json()["charges"])

    missing_csrf = client.put(
        "/admin/payout-deductions",
        json={"charges": []},
    )
    assert missing_csrf.status_code == 403
    invalid_settings = client.put(
        "/admin/payout-deductions",
        headers=admin_csrf,
        json={"charges": []},
    )
    assert invalid_settings.status_code == 422
    settings_response = client.put(
        "/admin/payout-deductions",
        headers=admin_csrf,
        json={
            "charges": [
                {"id": "vat", "enabled": True, "mode": "percentage", "value": 7.5},
                {"id": "transfer_fee", "enabled": True, "mode": "fixed", "value": 10.25},
                {"id": "app_fee", "enabled": False, "mode": "percentage", "value": 2},
                {"id": "other", "enabled": False, "mode": "fixed", "value": 0},
            ]
        },
    )
    assert settings_response.status_code == 200
    invalid_percentage = client.put(
        "/admin/payout-deductions",
        headers=admin_csrf,
        json={
            "charges": [
                {"id": "vat", "enabled": True, "mode": "percentage", "value": 100.01},
                {"id": "transfer_fee", "enabled": False, "mode": "fixed", "value": 0},
                {"id": "app_fee", "enabled": False, "mode": "percentage", "value": 0},
                {"id": "other", "enabled": False, "mode": "fixed", "value": 0},
            ]
        },
    )
    assert invalid_percentage.status_code == 422
    excessive_total = client.put(
        "/admin/payout-deductions",
        headers=admin_csrf,
        json={
            "charges": [
                {"id": "vat", "enabled": True, "mode": "percentage", "value": 60},
                {"id": "transfer_fee", "enabled": True, "mode": "percentage", "value": 50},
                {"id": "app_fee", "enabled": False, "mode": "percentage", "value": 0},
                {"id": "other", "enabled": False, "mode": "fixed", "value": 0},
            ]
        },
    )
    assert excessive_total.status_code == 422

    client.app.state.settings.payment_provider = "paystack"
    client.app.state.settings.paystack_secret_key = SecretStr(SECRET)
    transfers: list[int] = []
    monkeypatch.setattr(
        "app.routes.payouts.initiate_transfer",
        lambda settings, *, amount_kobo, recipient_code, reference: (
            transfers.append(amount_kobo) or {"transfer_code": "TRF_net_test"}
        ),
    )

    csrf = client.cookies["flingra_csrf"]
    payout_headers = {
        "X-CSRF-Token": csrf,
        "Idempotency-Key": "payout-with-fees-001",
    }
    payout = client.post(
        "/payouts",
        headers=payout_headers,
        json={"amountNaira": 1500, "currentPassword": "secure-password-123"},
    )
    assert payout.status_code == 201, payout.json()
    assert payout.json()["amountNaira"] == 1377.25
    assert "deductionAmountKobo" not in payout.json()
    assert transfers == [137725]

    db, generator = _session(client)
    try:
        db.execute(
            text(
                """
                UPDATE payout_deduction_settings
                SET enabled = FALSE, value = 0
                """
            )
        )
        db.commit()
    finally:
        generator.close()

    retry = client.post(
        "/payouts",
        headers=payout_headers,
        json={"amountNaira": 1500, "currentPassword": "secure-password-123"},
    )
    assert retry.status_code == 201
    assert retry.json()["amountNaira"] == 1377.25
    assert retry.json()["reference"] == payout.json()["reference"]
    assert transfers == [137725]
    assert client.get("/wallet/balance").json()["balanceNaira"] == 0

    db, generator = _session(client)
    try:
        transactions = db.execute(
            text(
                """
                SELECT transaction_type, amount_kobo, status
                FROM wallet_transactions
                WHERE account_id = :account_id
                ORDER BY transaction_type
                """
            ),
            {"account_id": account_id},
        ).mappings().all()
        assert [(row["transaction_type"], row["amount_kobo"]) for row in transactions] == [
            ("payout", -137725),
            ("payout-fee", -12275),
        ]
    finally:
        generator.close()

    webhook = json.dumps(
        {
            "event": "transfer.failed",
            "data": {"reference": payout.json()["reference"], "status": "failed"},
        },
        separators=(",", ":"),
    ).encode()
    signature = hmac.new(SECRET.encode(), webhook, hashlib.sha512).hexdigest()
    failed = client.post(
        "/webhooks/paystack",
        content=webhook,
        headers={"content-type": "application/json", "x-paystack-signature": signature},
    )
    assert failed.status_code == 200
    assert client.get("/wallet/balance").json()["balanceNaira"] == 1500
    db, generator = _session(client)
    try:
        fee_status = db.execute(
            text(
                """
                SELECT status FROM wallet_transactions
                WHERE account_id = :account_id AND transaction_type = 'payout-fee'
                """
            ),
            {"account_id": account_id},
        ).scalar_one()
        assert fee_status == "completed"
        amounts = db.execute(
            text(
                """
                SELECT transaction_type, amount_kobo
                FROM wallet_transactions WHERE account_id = :account_id
                """
            ),
            {"account_id": account_id},
        ).mappings().all()
        assert sum(int(row["amount_kobo"]) for row in amounts) == 0
    finally:
        generator.close()

    reject_below_minimum = client.put(
        "/admin/payout-deductions",
        headers=admin_csrf,
        json={
            "charges": [
                {"id": "vat", "enabled": True, "mode": "percentage", "value": 100},
                {"id": "transfer_fee", "enabled": False, "mode": "fixed", "value": 0},
                {"id": "app_fee", "enabled": False, "mode": "percentage", "value": 0},
                {"id": "other", "enabled": False, "mode": "fixed", "value": 0},
            ]
        },
    )
    assert reject_below_minimum.status_code == 200
    too_small_net = client.post(
        "/payouts",
        headers={
            "X-CSRF-Token": csrf,
            "Idempotency-Key": "payout-net-below-minimum",
        },
        json={"amountNaira": 1000, "currentPassword": "secure-password-123"},
    )
    assert too_small_net.status_code == 400
    assert too_small_net.json()["error"]["code"] == "PAYOUT_NET_AMOUNT_TOO_SMALL"
    assert client.get("/wallet/balance").json()["balanceNaira"] == 1500
