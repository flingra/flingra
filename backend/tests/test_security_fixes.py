import uuid

import pyotp
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.config import Settings
from app.dependencies import db_session
from app.main import create_app
from app.privacy_worker import process_privacy_requests
from app.referrals import ensure_referral_code
from app.security import hash_password
from test_admin_operations import seed_admin, seed_user
from test_calls_video import _login_as_candidate
from test_discovery import _create_candidate, _create_viewer
from test_middleware import FakeRedis


def _session(client):
    generator = client.app.dependency_overrides[db_session]()
    return next(generator), generator


def test_profile_patch_rejects_two_factor_fields(api_client, monkeypatch) -> None:
    client, _ = api_client
    _create_viewer(client, monkeypatch)
    csrf = client.cookies["flingra_csrf"]

    response = client.patch(
        "/profiles/me",
        headers={"X-CSRF-Token": csrf},
        json={"twoFactorEnabled": False},
    )
    assert response.status_code == 422

    method_response = client.patch(
        "/profiles/me",
        headers={"X-CSRF-Token": csrf},
        json={"twoFactorMethod": "email"},
    )
    assert method_response.status_code == 422


def test_mutable_profile_identity_cannot_bypass_gender_gates(api_client) -> None:
    client, _ = api_client
    man_id = _create_candidate(
        client,
        username="male-user",
        identity="man",
        discoverable_by="everyone",
        wants_to_discover="everyone",
    )
    woman_id = _create_candidate(
        client,
        username="female-user",
        identity="woman",
        discoverable_by="everyone",
        wants_to_discover="everyone",
    )
    db, generator = _session(client)
    try:
        db.execute(
            text("UPDATE profiles SET identity = 'woman' WHERE account_id = :id"),
            {"id": man_id},
        )
        db.execute(
            text("UPDATE profiles SET identity = 'man' WHERE account_id = :id"),
            {"id": woman_id},
        )
        db.commit()
    finally:
        generator.close()

    man_client = _login_as_candidate(client, man_id)
    assert (
        man_client.post(
            "/live-streams",
            headers={"X-CSRF-Token": man_client.cookies["flingra_csrf"]},
            json={"title": "Should be blocked"},
        ).status_code
        == 403
    )

    woman_client = _login_as_candidate(client, woman_id)
    assert (
        woman_client.post(
            "/calls/credits/purchase",
            headers={
                "X-CSRF-Token": woman_client.cookies["flingra_csrf"],
                "Idempotency-Key": "woman-credits-blocked-01",
            },
            json={"coins": 10},
        ).status_code
        == 403
    )
    assert (
        woman_client.post(
            "/chat/interests",
            headers={"X-CSRF-Token": woman_client.cookies["flingra_csrf"]},
            json={"targetId": man_id},
        ).status_code
        == 403
    )


def test_male_caller_with_private_identity_is_still_billed_as_payer(api_client) -> None:
    client, _ = api_client
    man_id = _create_candidate(
        client,
        username="private-man",
        identity="man",
        discoverable_by="everyone",
        wants_to_discover="everyone",
    )
    woman_id = _create_candidate(
        client,
        username="open-woman",
        identity="woman",
        discoverable_by="everyone",
        wants_to_discover="everyone",
    )
    db, generator = _session(client)
    try:
        db.execute(
            text("UPDATE profiles SET identity = 'private' WHERE account_id = :id"),
            {"id": man_id},
        )
        db.commit()
    finally:
        generator.close()

    man_client = _login_as_candidate(client, man_id)
    response = man_client.post(
        "/calls",
        headers={
            "X-CSRF-Token": man_client.cookies["flingra_csrf"],
            "Idempotency-Key": "private-man-free-call-check",
        },
        json={"targetId": woman_id, "callType": "audio"},
    )
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "CALL_CREDIT_REQUIRED"


def test_privacy_export_omits_other_users_reports_blocks_and_object_keys(api_client, monkeypatch) -> None:
    client, _ = api_client
    account_id = _create_viewer(client, monkeypatch)
    other_id = uuid.uuid4().hex
    db, generator = _session(client)
    try:
        db.execute(
            text(
                """
                INSERT INTO safety_reports (id, reporter_id, target_account_id, reason, description, status)
                VALUES (:r1, :other, :me, 'harassment', 'secret report against me', 'open'),
                       (:r2, :me, :other, 'other', 'report i filed', 'open')
                """
            ),
            {"r1": uuid.uuid4().hex, "r2": uuid.uuid4().hex, "other": other_id, "me": account_id},
        )
        db.execute(
            text(
                """
                INSERT INTO safety_blocks (blocker_id, blocked_id)
                VALUES (:other, :me), (:me, :other)
                """
            ),
            {"other": other_id, "me": account_id},
        )
        db.execute(
            text(
                """
                INSERT INTO media_objects (id, account_id, purpose, object_key, content_type, size_bytes, sha256)
                VALUES (:mid, :me, 'profile-photo', 'internal/secret/key', 'image/jpeg', 100, 'abc')
                """
            ),
            {"mid": uuid.uuid4().hex, "me": account_id},
        )
        db.commit()
    finally:
        generator.close()

    resp = client.post(
        "/settings/data-export",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
        json={"currentPassword": "secure-password-123"},
    )
    request_id = resp.json()["requestId"]
    db, generator = _session(client)
    try:
        process_privacy_requests(db, Settings(database_url="sqlite://"))
    finally:
        generator.close()

    exported = client.get(f"/settings/data-export/{request_id}").json()["result"]["data"]
    assert len(exported["safety_reports"]) == 1
    assert exported["safety_reports"][0]["reporter_id"] == account_id
    assert len(exported["safety_blocks"]) == 1
    assert exported["safety_blocks"][0]["blocker_id"] == account_id
    assert "object_key" not in exported["media_objects"][0]


def test_safety_check_in_rejects_unsafe_location_links_and_caps_contacts(api_client, monkeypatch) -> None:
    client, _ = api_client
    _create_viewer(client, monkeypatch)
    csrf = client.cookies["flingra_csrf"]

    for i in range(10):
        added = client.post(
            "/safety/emergency-contacts",
            headers={"X-CSRF-Token": csrf},
            json={"name": f"Contact {i}", "phone": f"+23480123456{i:02d}", "relationship": "Friend"},
        )
        assert added.status_code == 201
    eleventh = client.post(
        "/safety/emergency-contacts",
        headers={"X-CSRF-Token": csrf},
        json={"name": "Too many", "phone": "+2348012345699", "relationship": "Friend"},
    )
    assert eleventh.status_code == 400
    assert eleventh.json()["error"]["code"] == "MAX_EMERGENCY_CONTACTS"

    for bad_link in ("javascript:alert(1)", "http://maps.example.test/x", "data:text/html,hi"):
        bad = client.post(
            "/safety/check-ins",
            headers={"X-CSRF-Token": csrf},
            json={"message": "Help", "locationLink": bad_link},
        )
        assert bad.status_code == 400
        assert bad.json()["error"]["code"] == "INVALID_LOCATION_LINK"


def test_enabled_authenticator_secret_cannot_be_refetched_and_locks_on_brute_force(
    api_client, monkeypatch
) -> None:
    client, _ = api_client
    account_id = _create_viewer(client, monkeypatch)
    csrf = client.cookies["flingra_csrf"]
    secret = pyotp.random_base32()
    db, generator = _session(client)
    try:
        db.execute(
            text(
                """
                UPDATE profiles
                SET two_factor_enabled = TRUE, two_factor_method = 'authenticator', totp_secret = :secret
                WHERE account_id = :id
                """
            ),
            {"secret": secret, "id": account_id},
        )
        db.commit()
    finally:
        generator.close()

    setup_again = client.post("/auth/2fa/authenticator/setup", headers={"X-CSRF-Token": csrf})
    assert setup_again.status_code == 409

    for _ in range(4):
        bad = client.post(
            "/auth/2fa/authenticator/verify",
            headers={"X-CSRF-Token": csrf},
            json={"code": "000000"},
        )
        assert bad.status_code in {400, 423}
    locked = client.post(
        "/auth/2fa/authenticator/verify",
        headers={"X-CSRF-Token": csrf},
        json={"code": "000000"},
    )
    assert locked.status_code == 423


def test_admin_finance_and_privacy_routes_require_super_admin(api_client) -> None:
    client, _ = api_client
    seed_admin(client, role="admin")
    account_id = seed_user(client)
    csrf = client.cookies["flingra_admin_csrf"]

    assert client.get("/admin/payouts").status_code == 403
    assert client.get("/admin/privacy/requests").status_code == 403
    assert client.get("/admin/subscription-plans").status_code == 403
    assert client.get("/admin/gift-catalog").status_code == 403
    assert (
        client.post(
            f"/admin/users/{account_id}/wallet-adjustments",
            headers={"X-CSRF-Token": csrf},
            json={"amountNaira": "10", "reason": "Unauthorized"},
        ).status_code
        == 403
    )


def test_admin_mfa_setup_blocked_when_enabled_and_disable_locks_on_bad_codes(api_client) -> None:
    client, _ = api_client
    admin_id = seed_admin(client, role="super_admin")
    csrf = client.cookies["flingra_admin_csrf"]
    secret = pyotp.random_base32()
    db, generator = _session(client)
    try:
        db.execute(
            text("UPDATE admin_users SET totp_secret = :secret, totp_enabled = TRUE WHERE id = :id"),
            {"secret": secret, "id": admin_id},
        )
        db.commit()
    finally:
        generator.close()

    assert client.post("/admin/auth/mfa/setup", headers={"X-CSRF-Token": csrf}).status_code == 409
    for _ in range(5):
        resp = client.post(
            "/admin/auth/mfa/disable",
            headers={"X-CSRF-Token": csrf},
            json={"code": "000000"},
        )
        assert resp.status_code == 400
    locked = client.post(
        "/admin/auth/mfa/disable",
        headers={"X-CSRF-Token": csrf},
        json={"code": "000000"},
    )
    assert locked.status_code == 423


def test_current_session_returns_null_for_suspended_account(api_client, monkeypatch) -> None:
    client, _ = api_client
    account_id = _create_viewer(client, monkeypatch)
    db, generator = _session(client)
    try:
        db.execute(
            text("UPDATE accounts SET account_state = 'suspended' WHERE id = :id"),
            {"id": account_id},
        )
        db.commit()
    finally:
        generator.close()

    assert client.get("/auth/session").json() is None


def test_referral_code_is_not_derived_from_account_id(api_client, monkeypatch) -> None:
    client, _ = api_client
    account_id = _create_viewer(client, monkeypatch)
    db, generator = _session(client)
    try:
        code = ensure_referral_code(db, account_id)
        db.commit()
    finally:
        generator.close()

    assert code != account_id.replace("-", "")[-16:].upper()
    assert len(code) == 16


def test_api_docs_disabled_when_origin_allowlist_required() -> None:
    app = create_app(
        Settings(
            database_url="sqlite://",
            rate_limiting_enabled=False,
            require_origin_allowlist=True,
            allowed_origins=["https://app.example.test"],
        )
    )
    client = TestClient(app)
    assert client.get("/docs").status_code == 404
    assert client.get("/redoc").status_code == 404
    assert client.get("/openapi.json").status_code == 404


def test_new_sensitive_routes_are_rate_limited(api_client) -> None:
    client, _ = api_client
    client.app.state.settings.rate_limiting_enabled = True
    client.app.state.rate_limit_redis = FakeRedis()
    responses = [client.post("/admin/auth/mfa/disable", json={}) for _ in range(11)]
    assert responses[10].status_code == 429


def test_step_up_auth_blocks_payout_and_privacy_requests_without_password_or_mfa(
    api_client, monkeypatch
) -> None:
    client, _ = api_client
    account_id = _create_viewer(client, monkeypatch)
    csrf = client.cookies["flingra_csrf"]

    assert (
        client.post(
            "/settings/data-export",
            headers={"X-CSRF-Token": csrf},
            json={},
        ).status_code
        == 403
    )
    assert (
        client.post(
            "/settings/account/delete",
            headers={"X-CSRF-Token": csrf},
            json={"currentPassword": "wrong-password"},
        ).status_code
        == 403
    )

    secret = pyotp.random_base32()
    db, generator = _session(client)
    try:
        db.execute(
            text(
                """
                UPDATE profiles
                SET two_factor_enabled = TRUE, two_factor_method = 'authenticator', totp_secret = :secret
                WHERE account_id = :id
                """
            ),
            {"secret": secret, "id": account_id},
        )
        db.commit()
    finally:
        generator.close()

    missing_mfa = client.post(
        "/settings/data-export",
        headers={"X-CSRF-Token": csrf},
        json={"currentPassword": "secure-password-123"},
    )
    assert missing_mfa.status_code == 401
    assert missing_mfa.json()["error"]["code"] == "TWO_FACTOR_REQUIRED"

    valid_mfa = client.post(
        "/settings/data-export",
        headers={"X-CSRF-Token": csrf},
        json={"currentPassword": "secure-password-123", "mfaCode": pyotp.TOTP(secret).now()},
    )
    assert valid_mfa.status_code == 202


def test_totp_replay_protection_and_encryption_at_rest(api_client, monkeypatch) -> None:
    from pydantic import SecretStr
    from app.security import decrypt_totp_secret, encrypt_totp_secret

    client, _ = api_client
    settings = client.app.state.settings
    settings.totp_encryption_key = SecretStr("test-totp-encryption-key-material")
    account_id = _create_viewer(client, monkeypatch)
    csrf = client.cookies["flingra_csrf"]

    setup_resp = client.post("/auth/2fa/authenticator/setup", headers={"X-CSRF-Token": csrf})
    assert setup_resp.status_code == 200
    plain_secret = setup_resp.json()["secret"]

    db, generator = _session(client)
    try:
        stored = db.execute(
            text("SELECT totp_secret FROM profiles WHERE account_id = :id"),
            {"id": account_id},
        ).scalar_one()
    finally:
        generator.close()
    assert stored.startswith("enc:v1:")
    assert decrypt_totp_secret(stored, settings) == plain_secret
    assert encrypt_totp_secret(plain_secret, settings).startswith("enc:v1:")

    code = pyotp.TOTP(plain_secret).now()
    assert (
        client.post(
            "/auth/2fa/authenticator/verify",
            headers={"X-CSRF-Token": csrf},
            json={"code": code},
        ).status_code
        == 200
    )

    # Replaying the exact same TOTP code on login must be rejected.
    client.post("/auth/logout", headers={"X-CSRF-Token": csrf})
    replay_login = client.post(
        "/auth/login",
        json={"identifier": "viewer@example.test", "password": "secure-password-123", "mfaCode": code},
    )
    assert replay_login.status_code == 401
    assert replay_login.json()["error"]["code"] == "TWO_FACTOR_REQUIRED"


def test_held_meetup_payment_cannot_be_refunded_unilaterally(api_client) -> None:
    client, _ = api_client
    payer_id = _create_candidate(
        client,
        username="escrow-payer",
        identity="man",
        discoverable_by="everyone",
        wants_to_discover="everyone",
    )
    recipient_id = _create_candidate(
        client,
        username="escrow-recipient",
        identity="woman",
        discoverable_by="everyone",
        wants_to_discover="everyone",
    )
    payment_id = uuid.uuid4().hex
    thread_id = uuid.uuid4().hex
    db, generator = _session(client)
    try:
        db.execute(
            text("INSERT INTO chat_threads (id, participant_a_id, participant_b_id) VALUES (:id, :a, :b)"),
            {"id": thread_id, "a": min(payer_id, recipient_id), "b": max(payer_id, recipient_id)},
        )
        db.execute(
            text(
                """
                INSERT INTO meetup_payments (
                    id, thread_id, payer_id, recipient_id, payer_name, recipient_name,
                    amount_kobo, status, funds_reserved
                )
                VALUES (:id, :thread_id, :payer, :recipient, 'Payer', 'Recipient', 50000, 'held', FALSE)
                """
            ),
            {"id": payment_id, "thread_id": thread_id, "payer": payer_id, "recipient": recipient_id},
        )
        db.commit()
    finally:
        generator.close()

    payer_client = _login_as_candidate(client, payer_id)
    resp = payer_client.post(
        f"/chat/meetup-payments/{payment_id}/refund",
        headers={"X-CSRF-Token": payer_client.cookies["flingra_csrf"]},
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "PAYMENT_DISPUTE_REQUIRED"


def test_reconcile_initiating_payouts_refunds_unconfirmed_transfer(api_client, monkeypatch) -> None:
    import httpx
    from datetime import UTC, datetime, timedelta
    from pydantic import SecretStr
    from app import paystack
    from app.routes.payouts import reconcile_initiating_payouts

    client, _ = api_client
    account_id = _create_viewer(client, monkeypatch)
    settings = client.app.state.settings
    settings.payment_provider = "paystack"
    settings.paystack_secret_key = SecretStr("sk_test_reconcile")

    payout_id = uuid.uuid4().hex
    tx_id = uuid.uuid4().hex
    ref = f"flingra_payout_{payout_id}"
    old_time = datetime.now(UTC).replace(tzinfo=None) - timedelta(minutes=10)
    db, generator = _session(client)
    try:
        db.execute(
            text("UPDATE payout_processing_control SET enabled = TRUE WHERE id = 1")
        )
        db.execute(
            text("INSERT INTO wallet_accounts (account_id, balance_kobo) VALUES (:id, 0)"),
            {"id": account_id},
        )
        db.execute(
            text(
                """
                INSERT INTO wallet_transactions (id, account_id, transaction_type, amount_kobo, description, status)
                VALUES (:id, :account_id, 'payout', -50000, 'Stuck payout', 'pending')
                """
            ),
            {"id": tx_id, "account_id": account_id},
        )
        db.execute(
            text(
                """
                INSERT INTO payout_requests (
                    id, account_id, idempotency_key, reference, recipient_code,
                    amount_kobo, net_amount_kobo, deduction_amount_kobo,
                    wallet_transaction_id, fee_wallet_transaction_id,
                    status, created_at, updated_at
                )
                VALUES (
                    :id, :account_id, 'stuck-key-1', :ref, 'RCP_1',
                    50000, 50000, 0, :tx_id, NULL, 'initiating', :old_time, :old_time
                )
                """
            ),
            {"id": payout_id, "account_id": account_id, "ref": ref, "tx_id": tx_id, "old_time": old_time},
        )
        db.commit()
    finally:
        generator.close()

    transport = httpx.MockTransport(lambda _req: httpx.Response(404, json={"status": False}))
    original_client = httpx.Client
    monkeypatch.setattr(paystack.httpx, "Client", lambda **kw: original_client(transport=transport, **kw))

    db, generator = _session(client)
    try:
        assert reconcile_initiating_payouts(db, settings) == 1
        assert (
            db.execute(
                text("SELECT status FROM payout_requests WHERE id = :id"),
                {"id": payout_id},
            ).scalar_one()
            == "failed"
        )
        assert (
            db.execute(
                text("SELECT balance_kobo FROM wallet_accounts WHERE account_id = :id"),
                {"id": account_id},
            ).scalar_one()
            == 50000
        )
    finally:
        generator.close()

