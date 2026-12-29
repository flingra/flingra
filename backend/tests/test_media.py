import io
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import text

from app.routes import auth
from app.dependencies import db_session


class FakeObjectStorage:
    def __init__(self) -> None:
        self.objects: dict[str, tuple[bytes, str]] = {}
        self.video_resources: dict[str, dict[str, object]] = {}
        self.signed_upload_keys: list[str] = []

    def put(self, key: str, body: bytes, content_type: str) -> None:
        self.objects[key] = (body, content_type)

    def delete(self, key: str, content_type: str = "image/jpeg") -> None:
        self.objects.pop(key, None)
        self.video_resources.pop(key, None)

    def get_url(self, key: str, content_type: str = "image/jpeg") -> str:
        assert key in self.objects
        return f"https://private-storage.example.test/{key}?temporary=signature"

    def create_signed_video_upload(
        self,
        key: str,
        _content_type: str,
    ) -> dict[str, object]:
        self.signed_upload_keys.append(key)
        return {
            "uploadUrl": "https://api.cloudinary.com/v1_1/test-cloud/video/upload",
            "apiKey": "test-api-key",
            "signature": "test-signature",
            "params": {
                "public_id": key,
                "type": "authenticated",
                "upload_preset": "test-video-preset",
            },
        }

    def get_video_resource(self, key: str) -> dict[str, object]:
        return self.video_resources[key]


def image_bytes(format_name: str = "PNG") -> bytes:
    image = Image.new("RGB", (16, 12), color=(200, 30, 50))
    result = io.BytesIO()
    image.save(result, format=format_name)
    return result.getvalue()


def verified_woman_client(client: TestClient, monkeypatch, suffix: str = "") -> None:
    codes: list[str] = []
    monkeypatch.setattr(
        auth,
        "send_verification_code",
        lambda _settings, _recipient, code: codes.append(code),
    )
    response = client.post(
        "/auth/signup",
        json={
            "sex": "woman",
            "username": f"mediatest{suffix}",
            "identifier": f"media{suffix}@example.com",
            "password": "secure-password-123",
            "dateOfBirth": "1995-02-10",
            "acceptedTerms": True,
        },
    )
    assert response.status_code == 201
    verified = client.post(
        "/auth/verify-contact",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
        json={"code": codes[0]},
    )
    assert verified.status_code == 200


def _enable_video_upload(client: TestClient) -> None:
    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    try:
        account_id = client.get("/auth/session").json()["accountId"]
        db.execute(
            text(
                """
                UPDATE profiles
                SET onboarding_complete = TRUE, moderation_status = 'approved',
                    document_verification = 'verified'
                WHERE account_id = :account_id
                """
            ),
            {"account_id": account_id},
        )
        db.commit()
    finally:
        generator.close()


def test_profile_photo_upload_normalizes_image_and_returns_private_media_url(api_client, monkeypatch) -> None:
    client, _ = api_client
    verified_woman_client(client, monkeypatch)
    storage = FakeObjectStorage()
    client.app.state.media_storage = storage

    response = client.post(
        "/media/photos",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
        files={"file": ("profile.png", image_bytes(), "text/plain")},
    )

    assert response.status_code == 201
    result = response.json()
    assert result["mediaId"]
    assert result["url"] == f"/media/{result['mediaId']}"
    assert result["contentType"] == "image/jpeg"
    stored_content, stored_type = next(iter(storage.objects.values()))
    assert stored_content.startswith(b"\xff\xd8\xff")
    assert stored_type == "image/jpeg"


def test_identity_document_upload_is_private_and_sets_review_status(api_client, monkeypatch) -> None:
    client, _ = api_client
    verified_woman_client(client, monkeypatch)
    storage = FakeObjectStorage()
    client.app.state.media_storage = storage

    response = client.post(
        "/media/documents",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
        data={"documentType": "BVN"},
        files={"file": ("identity.png", image_bytes(), "image/png")},
    )

    assert response.status_code == 201
    media_id = response.json()["mediaId"]
    assert client.get(f"/media/{media_id}", follow_redirects=False).status_code == 307
    profile = client.get("/profiles/me").json()
    assert profile["documentType"] == "BVN"
    assert profile["documentVerification"] == "pending"


def test_upload_requires_csrf(api_client, monkeypatch) -> None:
    client, _ = api_client
    verified_woman_client(client, monkeypatch)
    client.app.state.media_storage = FakeObjectStorage()

    response = client.post("/media/photos", files={"file": ("photo.png", image_bytes(), "image/png")})

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "CSRF_FAILED"


def test_document_upload_accepts_male_account_and_requires_review(api_client, monkeypatch) -> None:
    client, _ = api_client
    codes: list[str] = []
    monkeypatch.setattr(auth, "send_verification_code", lambda _settings, _recipient, code: codes.append(code))
    response = client.post(
        "/auth/signup",
        json={
            "sex": "man",
            "username": "mediaman",
            "identifier": "man@example.com",
            "password": "secure-password-123",
            "dateOfBirth": "1995-02-10",
            "acceptedTerms": True,
        },
    )
    assert response.status_code == 201
    assert client.post(
        "/auth/verify-contact",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
        json={"code": codes[0]},
    ).status_code == 200
    storage = FakeObjectStorage()
    client.app.state.media_storage = storage

    response = client.post(
        "/media/documents",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
        data={"documentType": "NIN"},
        files={"file": ("identity.png", image_bytes(), "image/png")},
    )

    assert response.status_code == 201
    assert len(storage.objects) == 1
    profile = client.get("/profiles/me").json()
    assert profile["documentType"] == "NIN"
    assert profile["documentVerification"] == "pending"


def test_invalid_image_is_rejected_without_storage_write(api_client, monkeypatch) -> None:
    client, _ = api_client
    verified_woman_client(client, monkeypatch)
    storage = FakeObjectStorage()
    client.app.state.media_storage = storage

    response = client.post(
        "/media/photos",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
        files={"file": ("spoof.png", b"not an image", "image/png")},
    )

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "INVALID_IMAGE"
    assert storage.objects == {}


def test_oversized_image_is_rejected(api_client, monkeypatch) -> None:
    client, _ = api_client
    verified_woman_client(client, monkeypatch)
    client.app.state.settings.media_upload_max_bytes = 16

    response = client.post(
        "/media/photos",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
        files={"file": ("large.png", image_bytes(), "image/png")},
    )

    assert response.status_code == 413
    assert response.json()["error"]["code"] == "UPLOAD_TOO_LARGE"


def test_profile_cannot_reference_external_or_unowned_media(api_client, monkeypatch) -> None:
    client, _ = api_client
    verified_woman_client(client, monkeypatch)
    csrf_token = client.cookies["flingra_csrf"]

    external = client.patch(
        "/profiles/me",
        headers={"X-CSRF-Token": csrf_token},
        json={"photos": ["https://attacker.example/image.jpg"]},
    )
    unknown_media = client.patch(
        "/profiles/me",
        headers={"X-CSRF-Token": csrf_token},
        json={"photos": ["/media/" + "a" * 32]},
    )

    assert external.status_code == 400
    assert external.json()["error"]["code"] == "INVALID_PROFILE_MEDIA"
    assert unknown_media.status_code == 400
    assert unknown_media.json()["error"]["code"] == "INVALID_PROFILE_MEDIA"


def test_non_owner_cannot_read_pending_photo_or_identity_document(api_client, monkeypatch) -> None:
    client, _ = api_client
    verified_woman_client(client, monkeypatch)
    storage = FakeObjectStorage()
    client.app.state.media_storage = storage
    photo = client.post(
        "/media/photos",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
        files={"file": ("profile.png", image_bytes(), "image/png")},
    ).json()
    document = client.post(
        "/media/documents",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
        data={"documentType": "NIN"},
        files={"file": ("identity.png", image_bytes(), "image/png")},
    ).json()
    assert client.get(photo["url"], follow_redirects=False).status_code == 307
    assert client.get(document["url"], follow_redirects=False).status_code == 307

    with TestClient(client.app) as other_client:
        codes: list[str] = []
        monkeypatch.setattr(
            auth,
            "send_verification_code",
            lambda _settings, _recipient, code: codes.append(code),
        )
        signed_up = other_client.post(
            "/auth/signup",
            json={
                "sex": "man",
                "username": "mediaanother",
                "identifier": "another@example.com",
                "password": "secure-password-123",
                "dateOfBirth": "1995-02-10",
                "acceptedTerms": True,
            },
        )
        assert signed_up.status_code == 201
        verified = other_client.post(
            "/auth/verify-contact",
            headers={"X-CSRF-Token": other_client.cookies["flingra_csrf"]},
            json={"code": codes[0]},
        )
        assert verified.status_code == 200
        assert other_client.get(photo["url"], follow_redirects=False).status_code == 404
        assert other_client.get(document["url"], follow_redirects=False).status_code == 404


def test_profile_photo_access_respects_profile_visibility_and_blocks(api_client, monkeypatch) -> None:
    client, _ = api_client
    verified_woman_client(client, monkeypatch, "owner")
    _enable_video_upload(client)
    storage = FakeObjectStorage()
    client.app.state.media_storage = storage
    photo = client.post(
        "/media/photos",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
        files={"file": ("profile.png", image_bytes(), "image/png")},
    ).json()
    owner_id = client.get("/auth/session").json()["accountId"]

    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    try:
        db.execute(
            text("UPDATE profiles SET photos = :photos WHERE account_id = :account_id"),
            {"photos": f'["{photo["url"]}"]', "account_id": owner_id},
        )
        db.commit()
    finally:
        generator.close()

    with TestClient(client.app) as viewer:
        verified_woman_client(viewer, monkeypatch, "viewer")
        _enable_video_upload(viewer)
        assert viewer.get(photo["url"], follow_redirects=False).status_code == 307
        viewer_id = viewer.get("/auth/session").json()["accountId"]

        generator = viewer.app.dependency_overrides[db_session]()
        db = next(generator)
        try:
            db.execute(
                text(
                    """
                    UPDATE profiles
                    SET discoverable_by = 'men', wants_to_discover = 'men'
                    WHERE account_id = :account_id
                    """
                ),
                {"account_id": owner_id},
            )
            db.commit()
        finally:
            generator.close()
        assert viewer.get(photo["url"], follow_redirects=False).status_code == 404


def test_profile_photo_access_is_preserved_for_accepted_conversation_participants(api_client, monkeypatch) -> None:
    client, _ = api_client
    verified_woman_client(client, monkeypatch, "chatowner")
    _enable_video_upload(client)
    storage = FakeObjectStorage()
    client.app.state.media_storage = storage
    photo = client.post(
        "/media/photos",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
        files={"file": ("chat-owner.png", image_bytes(), "image/png")},
    ).json()
    owner_id = client.get("/auth/session").json()["accountId"]

    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    try:
        db.execute(
            text("UPDATE profiles SET photos = :photos WHERE account_id = :account_id"),
            {"photos": f'["{photo["url"]}"]', "account_id": owner_id},
        )
        db.commit()
    finally:
        generator.close()

    with TestClient(client.app) as viewer:
        verified_woman_client(viewer, monkeypatch, "chatviewer")
        _enable_video_upload(viewer)
        viewer_id = viewer.get("/auth/session").json()["accountId"]

        generator = viewer.app.dependency_overrides[db_session]()
        db = next(generator)
        try:
            db.execute(
                text(
                    """
                    UPDATE profiles
                    SET discoverable_by = 'men', wants_to_discover = 'men'
                    WHERE account_id = :account_id
                    """
                ),
                {"account_id": owner_id},
            )
            db.execute(
                text(
                    """
                    INSERT INTO chat_threads (id, participant_a_id, participant_b_id)
                    VALUES ('chat-thread-test', :first_id, :second_id)
                    """
                ),
                {
                    "first_id": min(owner_id, viewer_id),
                    "second_id": max(owner_id, viewer_id),
                },
            )
            db.execute(
                text(
                    """
                    INSERT INTO chat_interest_requests
                        (id, sender_id, recipient_id, status)
                    VALUES ('chat-interest-test', :owner_id, :viewer_id, 'accepted')
                    """
                ),
                {"owner_id": owner_id, "viewer_id": viewer_id},
            )
            db.commit()
        finally:
            generator.close()

        assert viewer.get(photo["url"], follow_redirects=False).status_code == 307

        generator = viewer.app.dependency_overrides[db_session]()
        db = next(generator)
        try:
            db.execute(
                text(
                    "INSERT INTO safety_blocks (blocker_id, blocked_id) VALUES (:viewer_id, :owner_id)"
                ),
                {"viewer_id": viewer_id, "owner_id": owner_id},
            )
            db.commit()
        finally:
            generator.close()
        assert viewer.get(photo["url"], follow_redirects=False).status_code == 404

        generator = viewer.app.dependency_overrides[db_session]()
        db = next(generator)
        try:
            db.execute(
                text("DELETE FROM safety_blocks WHERE blocker_id = :viewer_id AND blocked_id = :owner_id"),
                {"viewer_id": viewer_id, "owner_id": owner_id},
            )
            db.execute(
                text("UPDATE chat_interest_requests SET status = 'pending' WHERE id = 'chat-interest-test'")
            )
            db.commit()
        finally:
            generator.close()
        assert viewer.get(photo["url"], follow_redirects=False).status_code == 404

        generator = viewer.app.dependency_overrides[db_session]()
        db = next(generator)
        try:
            db.execute(
                text("UPDATE chat_interest_requests SET status = 'accepted' WHERE id = 'chat-interest-test'")
            )
            db.execute(
                text("UPDATE profiles SET moderation_status = 'pending' WHERE account_id = :owner_id"),
                {"owner_id": owner_id},
            )
            db.commit()
        finally:
            generator.close()
        assert viewer.get(photo["url"], follow_redirects=False).status_code == 404

        generator = viewer.app.dependency_overrides[db_session]()
        db = next(generator)
        try:
            db.execute(
                text("UPDATE profiles SET moderation_status = 'approved' WHERE account_id = :owner_id"),
                {"owner_id": owner_id},
            )
            db.commit()
        finally:
            generator.close()

    with TestClient(client.app) as unauthorized:
        verified_woman_client(unauthorized, monkeypatch, "chatunauthorized")
        _enable_video_upload(unauthorized)
        assert unauthorized.get(photo["url"], follow_redirects=False).status_code == 404

        generator = viewer.app.dependency_overrides[db_session]()
        db = next(generator)
        try:
            db.execute(
                text(
                    """
                    UPDATE profiles
                    SET discoverable_by = 'everyone', wants_to_discover = 'everyone'
                    WHERE account_id = :account_id
                    """
                ),
                {"account_id": owner_id},
            )
            db.execute(
                text("INSERT INTO safety_blocks (blocker_id, blocked_id) VALUES (:viewer_id, :owner_id)"),
                {"viewer_id": viewer_id, "owner_id": owner_id},
            )
            db.commit()
        finally:
            generator.close()
        assert viewer.get(photo["url"], follow_redirects=False).status_code == 404


def test_direct_video_upload_signs_server_key_and_persists_verified_provider_metadata(
    api_client, monkeypatch
) -> None:
    client, _ = api_client
    verified_woman_client(client, monkeypatch)
    _enable_video_upload(client)
    storage = FakeObjectStorage()
    client.app.state.media_storage = storage
    csrf = client.cookies["flingra_csrf"]

    oversized = client.post(
        "/media/direct-uploads",
        headers={"X-CSRF-Token": csrf},
        json={
            "purpose": "profile",
            "contentType": "video/mp4",
            "sizeBytes": 52 * 1024 * 1024 + 1,
        },
    )
    assert oversized.status_code == 413
    forged_key = client.post(
        "/media/direct-uploads",
        headers={"X-CSRF-Token": csrf},
        json={
            "purpose": "profile",
            "contentType": "video/mp4",
            "sizeBytes": 9 * 1024 * 1024,
            "objectKey": "accounts/victim/private/file",
        },
    )
    assert forged_key.status_code == 422

    intent = client.post(
        "/media/direct-uploads",
        headers={"X-CSRF-Token": csrf},
        json={
            "purpose": "profile",
            "contentType": "video/mp4",
            "sizeBytes": 9 * 1024 * 1024,
        },
    )
    assert intent.status_code == 201
    data = intent.json()
    media_id = data["mediaId"]
    object_key = storage.signed_upload_keys[-1]
    assert object_key.startswith("accounts/")
    assert object_key.endswith(f"/profile-video/{media_id}")
    assert data["params"]["public_id"] == object_key
    assert data["params"]["type"] == "authenticated"
    assert "api_secret" not in data

    storage.video_resources[object_key] = {
        "public_id": object_key,
        "resource_type": "video",
        "type": "authenticated",
        "format": "mp4",
        "bytes": 9 * 1024 * 1024,
    }
    completed = client.post(
        f"/media/direct-uploads/{media_id}/complete",
        headers={"X-CSRF-Token": csrf},
        json={"objectKey": "accounts/victim/private/file", "sizeBytes": 1},
    )
    assert completed.status_code == 201
    assert completed.json()["mediaId"] == media_id
    assert completed.json()["url"] == f"/media/{media_id}"

    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    try:
        row = db.execute(
            text(
                """
                SELECT account_id, purpose, object_key, content_type, size_bytes, sha256
                FROM media_objects WHERE id = :media_id
                """
            ),
            {"media_id": media_id},
        ).mappings().one()
        assert row["object_key"] == object_key
        assert row["purpose"] == "profile-video"
        assert row["content_type"] == "video/mp4"
        assert row["size_bytes"] == 9 * 1024 * 1024
        assert row["sha256"] is None
        assert db.execute(
            text("SELECT COUNT(*) FROM media_upload_intents WHERE id = :media_id"),
            {"media_id": media_id},
        ).scalar_one() == 0
    finally:
        generator.close()


def test_direct_video_completion_rejects_provider_size_mismatch(api_client, monkeypatch) -> None:
    client, _ = api_client
    verified_woman_client(client, monkeypatch)
    _enable_video_upload(client)
    storage = FakeObjectStorage()
    client.app.state.media_storage = storage
    csrf = client.cookies["flingra_csrf"]
    expected_size = 9 * 1024 * 1024

    intent = client.post(
        "/media/direct-uploads",
        headers={"X-CSRF-Token": csrf},
        json={"purpose": "post", "contentType": "video/webm", "sizeBytes": expected_size},
    )
    assert intent.status_code == 201
    media_id = intent.json()["mediaId"]
    object_key = storage.signed_upload_keys[-1]
    storage.video_resources[object_key] = {
        "public_id": object_key,
        "resource_type": "video",
        "type": "authenticated",
        "format": "webm",
        "bytes": expected_size + 1,
    }

    completed = client.post(
        f"/media/direct-uploads/{media_id}/complete",
        headers={"X-CSRF-Token": csrf},
    )
    assert completed.status_code == 400
    assert completed.json()["error"]["code"] == "INVALID_UPLOADED_MEDIA"
    assert object_key not in storage.video_resources


def test_direct_video_upload_intent_cannot_be_finalized_by_another_account(
    api_client, monkeypatch
) -> None:
    client, _ = api_client
    verified_woman_client(client, monkeypatch)
    _enable_video_upload(client)
    storage = FakeObjectStorage()
    client.app.state.media_storage = storage
    intent = client.post(
        "/media/direct-uploads",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
        json={"purpose": "profile", "contentType": "video/mp4", "sizeBytes": 9 * 1024 * 1024},
    )
    assert intent.status_code == 201

    with TestClient(client.app) as other_client:
        verified_woman_client(other_client, monkeypatch, "other")
        response = other_client.post(
            f"/media/direct-uploads/{intent.json()['mediaId']}/complete",
            headers={"X-CSRF-Token": other_client.cookies["flingra_csrf"]},
        )

    assert response.status_code == 404
    assert storage.video_resources == {}
