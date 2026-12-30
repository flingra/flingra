import hashlib
import io
import re

from PIL import Image
import pyotp
from sqlalchemy import text

from app.dependencies import db_session
from sqlalchemy import text

from app.routes import auth


def signup(client, *, headers=None, **overrides):
    payload = {
        "sex": "woman",
        "username": "testuser",
        "identifier": "test@example.com",
        "password": "secure-password-123",
        "dateOfBirth": "1995-02-10",
        "acceptedTerms": True,
    }
    payload.update(overrides)
    if "username" not in overrides:
        local_part = payload["identifier"].split("@", 1)[0]
        payload["username"] = f"u_{re.sub(r'[^a-zA-Z0-9_]', '_', local_part).lower()}"[:30]
    return client.post("/auth/signup", json=payload, headers=headers)


def upload_profile_photo(client) -> str:
    image = Image.new("RGB", (4, 4), color=(200, 30, 50))
    content = io.BytesIO()
    image.save(content, format="PNG")
    response = client.post(
        "/media/photos",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
        files={"file": ("profile.png", content.getvalue(), "image/png")},
    )
    assert response.status_code == 201
    return response.json()["url"]


def test_signup_verify_login_and_profile_round_trip(api_client, monkeypatch) -> None:
    client, delivered_codes = api_client

    def capture_code(_settings, _recipient, code):
        delivered_codes.append(code)

    monkeypatch.setattr(auth, "send_verification_code", capture_code)

    response = signup(client)

    assert response.status_code == 201
    assert response.json() == {"stage": "needs-verification"}
    assert "HttpOnly" in response.headers["set-cookie"]
    assert response.headers["X-CSRF-Token"] == client.cookies["flingra_csrf"]
    session_response = client.get("/auth/session")
    assert session_response.json()["stage"] == "needs-verification"
    assert session_response.headers["X-CSRF-Token"] == client.cookies["flingra_csrf"]
    draft = client.get("/profiles/me")
    assert draft.status_code == 200
    assert draft.json()["identity"] == "woman"
    assert draft.json()["username"] == "u_test"
    assert draft.json()["usernameChangeAvailableAt"]
    assert draft.json()["documentVerification"] == "unverified"

    verified = client.post(
        "/auth/verify-contact",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
        json={"code": delivered_codes[0]},
    )
    assert verified.status_code == 200
    assert verified.json() == {"stage": "needs-onboarding"}
    assert client.get("/auth/session").json()["stage"] == "needs-onboarding"

    signed_out = client.post(
        "/auth/logout",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
    )
    assert signed_out.status_code == 204
    assert client.get("/auth/session").json() is None
    signed_in = client.post(
        "/auth/login",
        json={"identifier": "TEST@example.com", "password": "secure-password-123"},
    )
    assert signed_in.status_code == 200
    assert signed_in.json()["stage"] == "needs-onboarding"

    csrf_token = client.cookies["flingra_csrf"]
    photo_url = upload_profile_photo(client)
    updated = client.patch(
        "/profiles/me",
        headers={"X-CSRF-Token": csrf_token},
        json={
            "displayName": "Tola",
            "bio": "Hello",
            "photos": [photo_url],
            "area": "Yaba, Lagos",
            "latitude": 6.5157,
            "longitude": 3.3645,
            "interests": ["Music"],
            "identity": "woman",
            "distanceKm": 0,
        },
    )
    assert updated.status_code == 200
    assert updated.json()["displayName"] == "Tola"
    assert updated.json()["photos"] == [photo_url]
    assert updated.json()["area"] == "Yaba, Lagos"
    assert updated.json()["latitude"] == 6.5157
    assert updated.json()["longitude"] == 3.3645
    saved_profile = client.get("/profiles/me").json()
    assert saved_profile["area"] == "Yaba, Lagos"
    assert saved_profile["latitude"] == 6.5157
    assert saved_profile["longitude"] == 3.3645


def test_email_two_factor_setup_sends_and_verifies_code(api_client, monkeypatch) -> None:
    client, delivered_codes = api_client
    two_factor_codes: list[str] = []
    monkeypatch.setattr(auth, "send_verification_code", lambda _settings, _recipient, code: delivered_codes.append(code))
    monkeypatch.setattr(auth, "send_two_factor_code", lambda _settings, _recipient, code: two_factor_codes.append(code))

    created = signup(client)
    assert created.status_code == 201
    csrf_token = client.cookies["flingra_csrf"]
    contact_verified = client.post(
        "/auth/verify-contact",
        headers={"X-CSRF-Token": csrf_token},
        json={"code": delivered_codes[0]},
    )
    assert contact_verified.status_code == 200

    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    try:
        db.execute(
            text(
                """
                CREATE TABLE two_factor_challenges (
                    account_id TEXT PRIMARY KEY,
                    code_hash TEXT NOT NULL,
                    expires_at DATETIME NOT NULL,
                    attempt_count INTEGER NOT NULL DEFAULT 0
                )
                """
            )
        )
        db.commit()
    finally:
        generator.close()

    sent = client.post("/auth/2fa/email/request", headers={"X-CSRF-Token": csrf_token})
    assert sent.status_code == 200
    assert sent.json() == {"status": "sent"}
    assert len(two_factor_codes) == 1
    account_id = client.get("/auth/session").json()["accountId"]
    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    try:
        challenge = db.execute(
            text("SELECT code_hash FROM two_factor_challenges WHERE account_id = :account_id"),
            {"account_id": account_id},
        ).scalar_one()
    finally:
        generator.close()
    assert challenge == hashlib.sha256(two_factor_codes[0].encode()).hexdigest()

    verified = client.post(
        "/auth/2fa/email/verify",
        headers={"X-CSRF-Token": csrf_token},
        json={"code": two_factor_codes[0]},
    )
    assert verified.status_code == 200
    assert verified.json() == {"status": "verified"}
    profile = client.get("/profiles/me")
    assert profile.json()["twoFactorEnabled"] is True
    assert profile.json()["twoFactorMethod"] == "email"

    assert client.post(
        "/auth/logout",
        headers={"X-CSRF-Token": csrf_token},
    ).status_code == 204
    challenge = client.post(
        "/auth/login",
        json={"identifier": "test@example.com", "password": "secure-password-123"},
    )
    assert challenge.status_code == 401
    assert challenge.json()["error"]["code"] == "TWO_FACTOR_REQUIRED"
    assert len(two_factor_codes) == 2
    accepted = client.post(
        "/auth/login",
        json={
            "identifier": "test@example.com",
            "password": "secure-password-123",
            "mfaCode": two_factor_codes[-1],
        },
    )
    assert accepted.status_code == 200


def test_password_login_requires_enabled_authenticator_code(api_client, monkeypatch) -> None:
    client, delivered_codes = api_client
    monkeypatch.setattr(auth, "send_verification_code", lambda _settings, _recipient, code: delivered_codes.append(code))

    assert signup(client).status_code == 201
    csrf_token = client.cookies["flingra_csrf"]
    assert client.post(
        "/auth/verify-contact",
        headers={"X-CSRF-Token": csrf_token},
        json={"code": delivered_codes[0]},
    ).status_code == 200

    secret = pyotp.random_base32()
    account_id = client.get("/auth/session").json()["accountId"]
    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    try:
        db.execute(
            text(
                """
                UPDATE profiles
                SET two_factor_enabled = TRUE,
                    two_factor_method = 'authenticator',
                    totp_secret = :secret
                WHERE account_id = :account_id
                """
            ),
            {"secret": secret, "account_id": account_id},
        )
        db.commit()
    finally:
        generator.close()

    assert client.post(
        "/auth/logout",
        headers={"X-CSRF-Token": csrf_token},
    ).status_code == 204

    challenge = client.post(
        "/auth/login",
        json={"identifier": "test@example.com", "password": "secure-password-123"},
    )
    assert challenge.status_code == 401
    assert challenge.json()["error"]["code"] == "TWO_FACTOR_REQUIRED"
    assert client.get("/auth/session").json() is None

    accepted = client.post(
        "/auth/login",
        json={
            "identifier": "test@example.com",
            "password": "secure-password-123",
            "mfaCode": pyotp.TOTP(secret).now(),
        },
    )
    assert accepted.status_code == 200
    assert client.get("/auth/session").json()["accountId"] == account_id

    assert client.post(
        "/auth/logout",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
    ).status_code == 204
    totp = pyotp.TOTP(secret)
    wrong_code = next(
        candidate
        for candidate in (f"{number:06d}" for number in range(10))
        if not totp.verify(candidate, valid_window=1)
    )
    for _ in range(5):
        rejected = client.post(
            "/auth/login",
            json={
                "identifier": "test@example.com",
                "password": "secure-password-123",
                "mfaCode": wrong_code,
            },
        )
        assert rejected.status_code == 401
    locked = client.post(
        "/auth/login",
        json={
            "identifier": "test@example.com",
            "password": "secure-password-123",
            "mfaCode": pyotp.TOTP(secret).now(),
        },
    )
    assert locked.status_code == 423


def test_signup_rejects_terms_email_and_minimum_age(api_client, monkeypatch) -> None:
    client, _ = api_client
    monkeypatch.setattr(auth, "send_verification_code", lambda *_: None)

    no_terms = signup(client, acceptedTerms=False)
    assert no_terms.status_code == 400
    assert no_terms.json()["error"]["code"] == "TERMS_REQUIRED"

    no_username = client.post(
        "/auth/signup",
        json={
            "sex": "woman",
            "identifier": "missing-username@example.com",
            "password": "secure-password-123",
            "dateOfBirth": "1995-02-10",
            "acceptedTerms": True,
        },
    )
    assert no_username.status_code == 422

    no_email = signup(client, identifier="not-an-email")
    assert no_email.status_code == 400
    assert no_email.json()["error"]["code"] == "EMAIL_REQUIRED"

    underage = signup(client, dateOfBirth="2008-01-01")
    assert underage.status_code == 400
    assert underage.json()["error"]["code"] == "INELIGIBLE_AGE"

    underage_man = signup(
        client,
        sex="man",
        identifier="young-man@example.com",
        dateOfBirth="2008-01-01",
    )
    assert underage_man.status_code == 400
    assert underage_man.json()["error"]["code"] == "INELIGIBLE_AGE"


def test_signup_rejects_duplicate_identifier(api_client, monkeypatch) -> None:
    client, _ = api_client
    monkeypatch.setattr(auth, "send_verification_code", lambda *_: None)

    first = signup(client)
    assert first.status_code == 201
    duplicate = signup(client)
    assert duplicate.status_code == 409
    assert duplicate.json()["error"]["code"] == "ACCOUNT_EXISTS"


def test_signup_replays_same_idempotency_key_without_duplicate_account(api_client, monkeypatch) -> None:
    client, delivered_codes = api_client
    monkeypatch.setattr(auth, "send_verification_code", lambda _settings, _recipient, code: delivered_codes.append(code))
    headers = {"Idempotency-Key": "signup-retry-key-001"}

    first = signup(client, headers=headers)
    replay = signup(client, headers=headers)

    assert first.status_code == 201
    assert replay.status_code == 201
    assert replay.json() == first.json() == {"stage": "needs-verification"}
    assert len(delivered_codes) == 1
    with client.app.state.monitoring_engine.connect() as connection:
        assert connection.exec_driver_sql("SELECT COUNT(*) FROM accounts").scalar_one() == 1


def test_signup_rejects_idempotency_key_reuse_with_different_details(api_client, monkeypatch) -> None:
    client, _ = api_client
    monkeypatch.setattr(auth, "send_verification_code", lambda *_: None)
    headers = {"Idempotency-Key": "signup-retry-key-002"}

    assert signup(client, headers=headers).status_code == 201
    replay = signup(client, headers=headers, password="another-password-123")

    assert replay.status_code == 409
    assert replay.json()["error"]["code"] == "IDEMPOTENCY_KEY_REUSED"


def test_profile_name_change_cooldowns_and_username_uniqueness(api_client, monkeypatch) -> None:
    client, _ = api_client
    monkeypatch.setattr(auth, "send_verification_code", lambda *_: None)
    assert signup(client, username="HandleOne").status_code == 201
    csrf_token = client.cookies["flingra_csrf"]
    db_generator = client.app.dependency_overrides[auth.db_session]()
    db = next(db_generator)
    try:
        db.execute(
            auth.text("UPDATE profiles SET onboarding_complete = TRUE")
        )
        db.commit()
    finally:
        db_generator.close()

    unavailable_username = client.patch(
        "/profiles/me",
        headers={"X-CSRF-Token": csrf_token},
        json={"username": "newhandle"},
    )
    assert unavailable_username.status_code == 429
    assert unavailable_username.json()["error"]["code"] == "USERNAME_CHANGE_COOLDOWN"

    first_name = client.patch(
        "/profiles/me",
        headers={"X-CSRF-Token": csrf_token},
        json={"displayName": "First name"},
    )
    assert first_name.status_code == 200
    second_name = client.patch(
        "/profiles/me",
        headers={"X-CSRF-Token": csrf_token},
        json={"displayName": "Second name"},
    )
    assert second_name.status_code == 200
    blocked_name = client.patch(
        "/profiles/me",
        headers={"X-CSRF-Token": csrf_token},
        json={"displayName": "Third name"},
    )
    assert blocked_name.status_code == 429
    assert blocked_name.json()["error"]["code"] == "DISPLAY_NAME_CHANGE_COOLDOWN"

    db_generator = client.app.dependency_overrides[auth.db_session]()
    db = next(db_generator)
    try:
        db.execute(
            auth.text(
                """
                UPDATE profiles SET username_changed_at = :changed_at
                WHERE account_id = :account_id
                """
            ),
            {
                "changed_at": auth._now() - auth.timedelta(days=61),
                "account_id": client.get("/auth/session").json()["accountId"],
            },
        )
        db.commit()
    finally:
        db_generator.close()

    changed_username = client.patch(
        "/profiles/me",
        headers={"X-CSRF-Token": csrf_token},
        json={"username": "  NewHandle "},
    )
    assert changed_username.status_code == 200
    assert changed_username.json()["username"] == "newhandle"
    assert changed_username.json()["usernameChangeAvailableAt"]

    duplicate_username = signup(
        client,
        identifier="different@example.com",
        username="NEWHANDLE",
    )
    assert duplicate_username.status_code == 409
    assert duplicate_username.json()["error"]["code"] == "USERNAME_TAKEN"


def test_referral_signup_does_not_credit_bonus_until_policy_is_decided(
    api_client, monkeypatch
) -> None:
    client, delivered_codes = api_client
    monkeypatch.setattr(
        auth,
        "send_verification_code",
        lambda _settings, _recipient, code: delivered_codes.append(code),
    )

    referrer = signup(client, identifier="referrer@example.test")
    assert referrer.status_code == 201
    assert client.post(
        "/auth/verify-contact",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
        json={"code": delivered_codes[0]},
    ).status_code == 200
    referral_code = client.get("/referrals/code").json()["code"]

    referred = signup(
        client,
        identifier="referred@example.test",
        referralCode=referral_code.lower(),
    )
    assert referred.status_code == 201
    assert client.post(
        "/auth/verify-contact",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
        json={"code": delivered_codes[1]},
    ).status_code == 200

    account_id = client.get("/auth/session").json()["accountId"]
    db_generator = client.app.dependency_overrides[auth.db_session]()
    db = next(db_generator)
    try:
        assert db.execute(
            text(
                "SELECT COALESCE((SELECT balance_kobo FROM wallet_accounts "
                "WHERE account_id = :account_id), 0)"
            ),
            {"account_id": account_id},
        ).scalar_one() == 0
        assert db.execute(
            text("SELECT COUNT(*) FROM referral_rewards WHERE referred_account_id = :account_id"),
            {"account_id": account_id},
        ).scalar_one() == 0
        assert db.execute(
            text(
                "SELECT COUNT(*) FROM wallet_transactions "
                "WHERE account_id = :account_id AND transaction_type = 'referral-bonus'"
            ),
            {"account_id": account_id},
        ).scalar_one() == 0
    finally:
        db_generator.close()

    assert client.get("/referrals").json() == []


def test_profile_patch_requires_csrf(api_client, monkeypatch) -> None:
    client, _ = api_client
    monkeypatch.setattr(auth, "send_verification_code", lambda *_: None)
    assert signup(client).status_code == 201

    response = client.patch("/profiles/me", json={"displayName": "Tola"})

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "CSRF_FAILED"


def test_csrf_requires_an_allowlisted_origin_when_configured(api_client, monkeypatch) -> None:
    client, _ = api_client
    monkeypatch.setattr(auth, "send_verification_code", lambda *_: None)
    assert signup(client).status_code == 201
    client.app.state.settings.allowed_origins = ["https://app.example.test"]
    csrf_token = client.cookies["flingra_csrf"]

    missing_origin = client.patch(
        "/profiles/me",
        headers={"X-CSRF-Token": csrf_token},
        json={"displayName": "Tola"},
    )
    denied_origin = client.patch(
        "/profiles/me",
        headers={"X-CSRF-Token": csrf_token, "Origin": "https://evil.example"},
        json={"displayName": "Tola"},
    )
    allowed_origin = client.patch(
        "/profiles/me",
        headers={"X-CSRF-Token": csrf_token, "Origin": "https://app.example.test"},
        json={"displayName": "Tola"},
    )

    assert missing_origin.status_code == 403
    assert denied_origin.status_code == 403
    assert allowed_origin.status_code == 200


def test_login_locks_account_after_five_incorrect_passwords(api_client, monkeypatch) -> None:
    client, _ = api_client
    monkeypatch.setattr(auth, "send_verification_code", lambda *_: None)
    assert signup(client).status_code == 201

    for _ in range(4):
        response = client.post(
            "/auth/login",
            json={"identifier": "test@example.com", "password": "incorrect-password"},
        )
        assert response.status_code == 401
        assert response.json()["error"]["code"] == "INVALID_CREDENTIALS"

    locked = client.post(
        "/auth/login",
        json={"identifier": "test@example.com", "password": "incorrect-password"},
    )
    assert locked.status_code == 423
    assert locked.json()["error"]["code"] == "ACCOUNT_LOCKED"

    correct_password = client.post(
        "/auth/login",
        json={"identifier": "test@example.com", "password": "secure-password-123"},
    )
    assert correct_password.status_code == 423


def test_login_rejects_existing_account_under_21(api_client, monkeypatch) -> None:
    client, _ = api_client
    monkeypatch.setattr(auth, "send_verification_code", lambda *_: None)
    assert signup(client, sex="man").status_code == 201

    db_generator = client.app.dependency_overrides[auth.db_session]()
    db = next(db_generator)
    try:
        db.execute(
            auth.text(
                "UPDATE accounts SET date_of_birth = :date_of_birth WHERE identifier = :identifier"
            ),
            {"date_of_birth": "2008-01-01", "identifier": "test@example.com"},
        )
        db.commit()
    finally:
        db_generator.close()

    existing_session = client.get("/profiles/me")
    assert existing_session.status_code == 403
    assert existing_session.json()["error"]["code"] == "INELIGIBLE_AGE"

    response = client.post(
        "/auth/login",
        json={"identifier": "test@example.com", "password": "secure-password-123"},
    )

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "INELIGIBLE_AGE"


def test_identity_verification_dependency_blocks_unapproved_profiles(api_client, monkeypatch) -> None:
    client, _ = api_client
    monkeypatch.setattr(auth, "send_verification_code", lambda *_: None)
    assert signup(client, sex="man").status_code == 201
    account_id = client.get("/auth/session").json()["accountId"]

    @client.app.get("/test/identity-verified")
    def protected_identity_route(account: auth.IdentityVerifiedAccount) -> dict[str, str]:
        return {"accountId": account.account_id}

    db_generator = client.app.dependency_overrides[auth.db_session]()
    db = next(db_generator)
    try:
        for status in ("unverified", "pending", "rejected"):
            db.execute(
                auth.text(
                    """
                    UPDATE profiles
                    SET document_verification = :status
                    WHERE account_id = :account_id
                    """
                ),
                {"status": status, "account_id": account_id},
            )
            db.commit()
            blocked = client.get("/test/identity-verified")
            assert blocked.status_code == 403
            assert blocked.json()["error"]["code"] == "IDENTITY_VERIFICATION_REQUIRED"
        db.execute(
            auth.text(
                "UPDATE profiles SET document_verification = 'verified' WHERE account_id = :account_id"
            ),
            {"account_id": account_id},
        )
        db.commit()
    finally:
        db_generator.close()

    verified = client.get("/test/identity-verified")
    assert verified.status_code == 200
    assert verified.json() == {"accountId": account_id}


def test_onboarding_completes_without_facial_verification_and_stays_pending_review(api_client, monkeypatch) -> None:
    client, delivered_codes = api_client
    monkeypatch.setattr(auth, "send_verification_code", lambda _settings, _recipient, code: delivered_codes.append(code))
    assert signup(client).status_code == 201
    assert client.post(
        "/auth/verify-contact",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
        json={"code": delivered_codes[0]},
    ).json() == {"stage": "needs-onboarding"}

    csrf_token = client.cookies["flingra_csrf"]
    photo_url = upload_profile_photo(client)
    patched = client.patch(
        "/profiles/me",
        headers={"X-CSRF-Token": csrf_token},
        json={"displayName": "Tola", "photos": [photo_url]},
    )
    assert patched.status_code == 200
    patched_during_onboarding = client.patch(
        "/profiles/me",
        headers={"X-CSRF-Token": csrf_token},
        json={"displayName": "Tola Updated"},
    )
    assert patched_during_onboarding.status_code == 200

    response = client.post(
        "/auth/onboarding/complete",
        headers={"X-CSRF-Token": csrf_token},
    )

    assert response.status_code == 200
    assert response.json()["stage"] == "active"
    db_generator = client.app.dependency_overrides[auth.db_session]()
    db = next(db_generator)
    try:
        assert db.execute(
            auth.text("SELECT account_state FROM accounts WHERE id = :account_id"),
            {"account_id": response.json()["accountId"]},
        ).scalar_one() == "active"
    finally:
        db_generator.close()
    completed_profile = client.get("/profiles/me").json()
    assert completed_profile["onboardingComplete"] is True
    assert completed_profile["displayNameChangeAvailableAt"]
    assert completed_profile["moderationStatus"] == "pending"
    assert "selfieVerification" not in completed_profile
    assert "selfiePhoto" not in completed_profile
