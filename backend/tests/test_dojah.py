import hashlib
import hmac
import io
import json
from datetime import UTC, datetime, timedelta
from typing import Any

from PIL import Image
from pydantic import SecretStr
from sqlalchemy import text

from app.config import Settings
from app.dependencies import db_session
from app.dojah import DojahClient
from app.routes.identity_verification import get_dojah_client
from test_discovery import _create_viewer


class FakeDojahClient:
    configured = True

    def __init__(self) -> None:
        self.download_count = 0

    def initiate(self, document_type: str, verification_id: str) -> tuple[str, str, str]:
        return (
            f"dojah-{verification_id}",
            "test-ucode",
            "https://identity.dojah.io/verify/test-ucode",
        )

    def verify_webhook_signature(self, body: bytes, signature: str | None) -> bool:
        return signature == "valid"

    async def download_image(self, url: str, max_bytes: int) -> tuple[bytes, str]:
        self.download_count += 1
        output = io.BytesIO()
        Image.new("RGB", (3, 3), "white").save(output, format="JPEG")
        return output.getvalue(), "image/jpeg"


def _session(client):
    generator = client.app.dependency_overrides[db_session]()
    return next(generator), generator


def _configure_dojah(client, fake: FakeDojahClient) -> None:
    client.app.state.settings.dojah_app_id = "test-app-id"
    client.app.state.settings.dojah_secret_key = SecretStr("test-secret")
    client.app.state.settings.dojah_webhook_secret = SecretStr("test-webhook-secret")
    client.app.dependency_overrides[get_dojah_client] = lambda: fake


def _completed_event(verification_id: str, *, birth_date: str = "1990-02-10") -> dict[str, object]:
    return {
        "metadata": {"flingraVerificationId": verification_id},
        "reference_id": "dojah-reference",
        "verification_status": "Completed",
        "status": True,
        "id_url": "https://files.dojah.io/id/front.jpg",
        "back_url": "https://files.dojah.io/id/back.jpg",
        "data": {
            "government_data": {
                "status": True,
                "data": {
                    "nin": {
                        "entity": {
                            "birthdate": birth_date,
                            "gender": "M",
                        }
                    }
                },
            },
            "selfie": {"status": True, "match": True, "selfie_url": "https://files.dojah.io/selfie.jpg"},
        },
    }


def test_dojah_start_requires_explicit_consent_and_saves_provider_session(api_client, monkeypatch) -> None:
    client, _ = api_client
    account_id = _create_viewer(client, monkeypatch, document_status="unverified")
    fake = FakeDojahClient()
    _configure_dojah(client, fake)
    csrf = client.cookies["flingra_csrf"]

    denied = client.post(
        "/identity-verification/dojah/start",
        headers={"X-CSRF-Token": csrf},
        json={"documentType": "NIN", "consent": False},
    )
    assert denied.status_code == 400, denied.text

    started = client.post(
        "/identity-verification/dojah/start",
        headers={"X-CSRF-Token": csrf},
        json={"documentType": "NIN", "consent": True},
    )
    assert started.status_code == 201
    assert started.json()["verificationUrl"] == "https://identity.dojah.io/verify/test-ucode"
    db, generator = _session(client)
    try:
        row = db.execute(
            text(
                """
                SELECT status, document_type, consent_version, previous_document_status
                FROM dojah_verifications WHERE id = :id
                """
            ),
            {"id": started.json()["verificationId"]},
        ).mappings().one()
        assert row["status"] == "ongoing"
        assert row["document_type"] == "NIN"
        assert row["consent_version"] == "dojah-disclosure-v1"
        assert row["previous_document_status"] == "unverified"
        assert db.execute(
            text("SELECT document_verification FROM profiles WHERE account_id = :id"),
            {"id": account_id},
        ).scalar_one() == "unverified"
    finally:
        generator.close()


def test_dojah_webhook_archives_private_files_and_verifies_matching_account(api_client, monkeypatch) -> None:
    client, _ = api_client
    account_id = _create_viewer(client, monkeypatch, document_status="unverified")
    fake = FakeDojahClient()
    _configure_dojah(client, fake)
    started = client.post(
        "/identity-verification/dojah/start",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
        json={"documentType": "NIN", "consent": True},
    )
    verification_id = started.json()["verificationId"]

    event = _completed_event(verification_id)
    response = client.post(
        "/webhooks/dojah",
        headers={"x-dojah-signature": "valid"},
        content=json.dumps(event),
    )
    assert response.status_code == 200
    db, generator = _session(client)
    try:
        verification = db.execute(
            text("SELECT status, result_reason, provider_status FROM dojah_verifications WHERE id = :id"),
            {"id": verification_id},
        ).mappings().one()
        assert db.execute(
            text("SELECT document_verification FROM profiles WHERE account_id = :id"),
            {"id": account_id},
        ).scalar_one() == "verified", dict(verification)
        saved = db.execute(
            text(
                """
                SELECT id, purpose FROM media_objects
                WHERE account_id = :id AND purpose LIKE 'dojah-identity-%'
                ORDER BY purpose
                """
            ),
            {"id": account_id},
        ).all()
        assert {row.purpose for row in saved} == {
            "dojah-identity-document",
            "dojah-identity-document-back",
            "dojah-identity-selfie",
        }
        media_ids = [row.id for row in saved]
    finally:
        generator.close()

    for media_id in media_ids:
        assert client.get(f"/media/{media_id}").status_code == 404

    duplicate = client.post(
        "/webhooks/dojah",
        headers={"x-dojah-signature": "valid"},
        content=json.dumps(event),
    )
    assert duplicate.status_code == 200
    assert fake.download_count == 3
    status = client.get("/identity-verification/dojah/status")
    assert status.status_code == 200
    assert status.json()["verification"]["status"] == "verified"
    assert status.json()["verification"]["verificationUrl"] is None


def test_dojah_profile_mismatch_is_rejected_without_unlocking_features(api_client, monkeypatch) -> None:
    client, _ = api_client
    account_id = _create_viewer(client, monkeypatch, document_status="unverified")
    fake = FakeDojahClient()
    _configure_dojah(client, fake)
    started = client.post(
        "/identity-verification/dojah/start",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
        json={"documentType": "BVN", "consent": True},
    )
    event = _completed_event(started.json()["verificationId"], birth_date="1991-02-10")
    response = client.post(
        "/webhooks/dojah",
        headers={"x-dojah-signature": "valid"},
        content=json.dumps(event),
    )
    assert response.status_code == 200
    db, generator = _session(client)
    try:
        assert db.execute(
            text("SELECT document_verification FROM profiles WHERE account_id = :id"),
            {"id": account_id},
        ).scalar_one() == "rejected"
        assert db.execute(
            text("SELECT result_reason FROM dojah_verifications WHERE id = :id"),
            {"id": started.json()["verificationId"]},
        ).scalar_one() == "date_of_birth_mismatch"
    finally:
        generator.close()


def test_manual_upload_supersedes_dojah_session_and_ignores_late_webhook(api_client, monkeypatch) -> None:
    client, _ = api_client
    account_id = _create_viewer(client, monkeypatch, document_status="unverified")
    fake = FakeDojahClient()
    _configure_dojah(client, fake)
    csrf = client.cookies["flingra_csrf"]
    started = client.post(
        "/identity-verification/dojah/start",
        headers={"X-CSRF-Token": csrf},
        json={"documentType": "NIN", "consent": True},
    )
    verification_id = started.json()["verificationId"]
    output = io.BytesIO()
    Image.new("RGB", (3, 3), "white").save(output, format="JPEG")

    uploaded = client.post(
        "/media/documents",
        headers={"X-CSRF-Token": csrf},
        data={"documentType": "NIN"},
        files={"file": ("identity.jpg", output.getvalue(), "image/jpeg")},
    )
    assert uploaded.status_code == 201

    webhook = client.post(
        "/webhooks/dojah",
        headers={"x-dojah-signature": "valid"},
        content=json.dumps(_completed_event(verification_id)),
    )
    assert webhook.status_code == 200
    db, generator = _session(client)
    try:
        assert db.execute(
            text("SELECT status FROM dojah_verifications WHERE id = :id"),
            {"id": verification_id},
        ).scalar_one() == "abandoned"
        assert db.execute(
            text("SELECT document_verification FROM profiles WHERE account_id = :id"),
            {"id": account_id},
        ).scalar_one() == "pending"
        assert db.execute(
            text(
                "SELECT COUNT(*) FROM media_objects WHERE account_id = :id "
                "AND purpose LIKE 'dojah-identity-%'"
            ),
            {"id": account_id},
        ).scalar_one() == 0
    finally:
        generator.close()


def test_dojah_start_expires_stale_session_before_allowing_retry(api_client, monkeypatch) -> None:
    client, _ = api_client
    _create_viewer(client, monkeypatch, document_status="unverified")
    fake = FakeDojahClient()
    _configure_dojah(client, fake)
    csrf = client.cookies["flingra_csrf"]

    first = client.post(
        "/identity-verification/dojah/start",
        headers={"X-CSRF-Token": csrf},
        json={"documentType": "NIN", "consent": True},
    )
    assert first.status_code == 201
    db, generator = _session(client)
    try:
        db.execute(
            text(
                "UPDATE dojah_verifications SET created_at = :created_at WHERE id = :id"
            ),
            {
                "id": first.json()["verificationId"],
                "created_at": datetime.now(UTC).replace(tzinfo=None) - timedelta(hours=2),
            },
        )
        db.commit()
    finally:
        generator.close()

    second = client.post(
        "/identity-verification/dojah/start",
        headers={"X-CSRF-Token": csrf},
        json={"documentType": "BVN", "consent": True},
    )
    assert second.status_code == 201
    assert second.json()["verificationId"] != first.json()["verificationId"]
    db, generator = _session(client)
    try:
        assert db.execute(
            text("SELECT status FROM dojah_verifications WHERE id = :id"),
            {"id": first.json()["verificationId"]},
        ).scalar_one() == "abandoned"
    finally:
        generator.close()


def test_dojah_signature_is_hmac_sha256_over_exact_request_body() -> None:
    secret = "test-webhook-secret"
    body = b'{"verification_status":"Completed"}'
    signature = hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    client = DojahClient(Settings(dojah_webhook_secret=secret))

    assert client.verify_webhook_signature(body, signature)
    assert not client.verify_webhook_signature(body + b" ", signature)
    assert not client.verify_webhook_signature(body, "invalid")


def test_dojah_session_uses_raw_server_side_secret_and_local_correlation(monkeypatch) -> None:
    captured: dict[str, Any] = {}

    class Response:
        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict[str, object]:
            return {"entity": {"ucode": "test-ucode", "reference_id": "provider-reference"}}

    def fake_post(url: str, **kwargs: Any) -> Response:
        captured["url"] = url
        captured.update(kwargs)
        return Response()

    monkeypatch.setattr("app.dojah.httpx.post", fake_post)
    client = DojahClient(
        Settings(
            dojah_environment="sandbox",
            dojah_app_id="test-app-id",
            dojah_secret_key="raw-secret",
            dojah_webhook_secret="webhook-secret",
            cloudinary_cloud_name="test-cloud",
            cloudinary_api_key="test-cloud-key",
            cloudinary_api_secret="test-cloud-secret",
        )
    )
    verification_id = "a" * 32

    provider_reference, ucode, verification_url = client.initiate("NIN", verification_id)

    assert captured["url"] == "https://sandbox.dojah.io/api/v1/kyc/verification/initiate"
    assert captured["headers"]["AppId"] == "test-app-id"
    assert captured["headers"]["Authorization"] == "raw-secret"
    assert captured["json"]["reference_id"] == f"flingra-{verification_id}"
    assert captured["json"]["type"] == "nin_with_selfie"
    assert captured["json"]["metadata"]["flingraVerificationId"] == verification_id
    assert provider_reference == "provider-reference"
    assert ucode == "test-ucode"
    assert verification_url == "https://identity.dojah.io/verify/test-ucode"
