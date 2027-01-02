import io
import json
import uuid
from datetime import UTC, datetime, timedelta

from PIL import Image
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.config import Settings
from app.dependencies import db_session
from app.privacy_worker import process_privacy_requests
from test_discovery import _create_candidate, _create_viewer


def _session(client):
    generator = client.app.dependency_overrides[db_session]()
    return next(generator), generator


def test_social_profile_posts_support_privacy_and_likes(api_client, monkeypatch) -> None:
    owner_client, _ = api_client
    owner_id = _create_viewer(owner_client, monkeypatch, sex="woman")
    post_id = uuid.uuid4().hex
    db, generator = _session(owner_client)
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
                INSERT INTO member_posts (id, author_id, photos, caption, visibility)
                VALUES (:id, :author_id, '["/media/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]', 'A post', 'public')
                """
            ),
            {"id": post_id, "author_id": owner_id},
        )
        db.commit()
    finally:
        generator.close()

    viewer_client = TestClient(owner_client.app)
    signup = viewer_client.post(
        "/auth/signup",
        json={
            "sex": "man",
            "username": "postviewer",
            "identifier": "postviewer@example.test",
            "password": "secure-password-123",
            "dateOfBirth": "1990-02-10",
            "acceptedTerms": True,
        },
    )
    assert signup.status_code == 201
    viewer_id = viewer_client.get("/auth/session").json()["accountId"]
    db, generator = _session(owner_client)
    try:
        db.execute(
            text("UPDATE accounts SET email_verified = TRUE, account_state = 'active' WHERE id = :id"),
            {"id": viewer_id},
        )
        db.execute(
            text(
                """
                UPDATE profiles
                SET onboarding_complete = TRUE, moderation_status = 'approved',
                    document_verification = 'verified', identity = 'man'
                WHERE account_id = :id
                """
            ),
            {"id": viewer_id},
        )
        db.commit()
    finally:
        generator.close()

    public_posts = viewer_client.get(f"/posts/profile/{owner_id}")
    assert public_posts.status_code == 200
    assert public_posts.json()[0]["visibility"] == "public"
    assert public_posts.json()[0]["likeCount"] == 0

    liked = viewer_client.post(
        f"/posts/{post_id}/like",
        headers={"X-CSRF-Token": viewer_client.cookies["flingra_csrf"]},
    )
    assert liked.status_code == 200
    assert liked.json()["likeCount"] == 1
    assert liked.json()["likedByMe"] is True
    assert viewer_client.post(
        f"/posts/{post_id}/like",
        headers={"X-CSRF-Token": viewer_client.cookies["flingra_csrf"]},
    ).json()["likeCount"] == 1
    own_posts = owner_client.get("/posts/me")
    assert own_posts.status_code == 200
    assert own_posts.json()[0]["likeCount"] == 1
    unliked = viewer_client.delete(
        f"/posts/{post_id}/like",
        headers={"X-CSRF-Token": viewer_client.cookies["flingra_csrf"]},
    )
    assert unliked.status_code == 200
    assert unliked.json()["likeCount"] == 0
    assert unliked.json()["likedByMe"] is False
    assert viewer_client.post(
        f"/posts/{post_id}/like",
        headers={"X-CSRF-Token": viewer_client.cookies["flingra_csrf"]},
    ).json()["likeCount"] == 1

    unauthorized = viewer_client.patch(
        f"/posts/{post_id}/visibility",
        headers={"X-CSRF-Token": viewer_client.cookies["flingra_csrf"]},
        json={"visibility": "private"},
    )
    assert unauthorized.status_code == 404

    private = owner_client.patch(
        f"/posts/{post_id}/visibility",
        headers={"X-CSRF-Token": owner_client.cookies["flingra_csrf"]},
        json={"visibility": "private"},
    )
    assert private.status_code == 200
    assert private.json()["visibility"] == "private"
    assert owner_client.get("/posts/me").json()[0]["visibility"] == "private"
    assert viewer_client.get(f"/posts/profile/{owner_id}").json() == []
    assert viewer_client.post(
        f"/posts/{post_id}/like",
        headers={"X-CSRF-Token": viewer_client.cookies["flingra_csrf"]},
    ).status_code == 404
    deleted = owner_client.delete(
        f"/posts/{post_id}",
        headers={"X-CSRF-Token": owner_client.cookies["flingra_csrf"]},
    )
    assert deleted.status_code == 204
    assert owner_client.get("/posts/me").json() == []


def test_settings_sessions_password_and_privacy_requests(api_client, monkeypatch) -> None:
    client, _ = api_client
    account_id = _create_viewer(client, monkeypatch)
    csrf = client.cookies["flingra_csrf"]

    sessions = client.get("/settings/sessions")
    assert sessions.status_code == 200
    assert len(sessions.json()) == 1
    assert sessions.json()[0]["current"] is True

    changed = client.post(
        "/settings/password",
        headers={"X-CSRF-Token": csrf},
        json={"currentPassword": "secure-password-123", "newPassword": "new-secure-password-456"},
    )
    assert changed.status_code == 204
    old_login = client.post(
        "/auth/login",
        json={"identifier": "viewer@example.test", "password": "secure-password-123"},
    )
    assert old_login.status_code == 401

    export = client.post(
        "/settings/data-export",
        headers={"X-CSRF-Token": csrf},
        json={"currentPassword": "new-secure-password-456"},
    )
    assert export.status_code == 202
    assert export.json()["status"] == "queued"

    deletion = client.post(
        "/settings/account/delete",
        headers={"X-CSRF-Token": csrf},
        json={"currentPassword": "new-secure-password-456"},
    )
    assert deletion.status_code == 202
    db, generator = _session(client)
    try:
        assert db.execute(
            text("SELECT account_state FROM accounts WHERE id = :account_id"),
            {"account_id": account_id},
        ).scalar_one() == "deletion_requested"
        assert db.execute(
            text("SELECT COUNT(*) FROM privacy_requests WHERE account_id = :account_id"),
            {"account_id": account_id},
        ).scalar_one() == 2
    finally:
        generator.close()


def test_privacy_export_worker_completes_and_exposes_only_owner_data(api_client, monkeypatch) -> None:
    client, _ = api_client
    account_id = _create_viewer(client, monkeypatch)
    db, generator = _session(client)
    try:
        db.execute(
            text("UPDATE profiles SET totp_secret = :secret WHERE account_id = :account_id"),
            {"secret": "must-not-be-exported", "account_id": account_id},
        )
        db.commit()
    finally:
        generator.close()
    thread_id = uuid.uuid4().hex
    message_id = uuid.uuid4().hex
    db, generator = _session(client)
    try:
        db.execute(
            text(
                """
                INSERT INTO chat_threads (id, participant_a_id, participant_b_id)
                VALUES (:id, :account_id, 'another-account')
                """
            ),
            {"id": thread_id, "account_id": account_id},
        )
        db.execute(
            text(
                """
                INSERT INTO chat_messages (id, thread_id, author_id, message_text)
                VALUES (:id, :thread_id, :account_id, 'export this message')
                """
            ),
            {"id": message_id, "thread_id": thread_id, "account_id": account_id},
        )
        db.commit()
    finally:
        generator.close()

    response = client.post(
        "/settings/data-export",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
        json={"currentPassword": "secure-password-123"},
    )
    request_id = response.json()["requestId"]
    db, generator = _session(client)
    try:
        assert process_privacy_requests(db, Settings(database_url="sqlite://")) == 1
        assert process_privacy_requests(db, Settings(database_url="sqlite://")) == 0
    finally:
        generator.close()

    export = client.get(f"/settings/data-export/{request_id}")
    assert export.status_code == 200
    payload = export.json()
    assert payload["status"] == "completed"
    assert payload["result"]["account"]["id"] == account_id
    assert "password_hash" not in payload["result"]["account"]
    assert "totp_secret" not in payload["result"]["profile"]
    assert payload["result"]["data"]["chat_messages"][0]["id"] == message_id


def test_privacy_deletion_worker_erases_account_content_and_revokes_sessions(api_client, monkeypatch) -> None:
    client, _ = api_client
    account_id = _create_viewer(client, monkeypatch)
    csrf = client.cookies["flingra_csrf"]
    storage = client.app.state.media_storage
    media_id = uuid.uuid4().hex
    object_key = f"accounts/{account_id}/{media_id}"
    pending_upload_id = uuid.uuid4().hex
    pending_object_key = f"accounts/{account_id}/profile-video/{pending_upload_id}"
    storage.put(object_key, b"private media", "image/jpeg")
    storage.objects[pending_object_key] = (b"pending video", "video/mp4")
    db, generator = _session(client)
    try:
        db.execute(
            text(
                """
                INSERT INTO media_objects
                    (id, account_id, purpose, object_key, content_type, size_bytes, sha256)
                VALUES (:id, :account_id, 'profile-photo', :object_key, 'image/jpeg', 13, 'hash')
                """
            ),
            {"id": media_id, "account_id": account_id, "object_key": object_key},
        )
        db.execute(
            text(
                """
                INSERT INTO media_upload_intents (
                    id, account_id, purpose, object_key, content_type,
                    expected_size_bytes, max_size_bytes, status, expires_at
                )
                VALUES (
                    :id, :account_id, 'profile-video', :object_key, 'video/mp4',
                    9, 100, 'pending', CURRENT_TIMESTAMP
                )
                """
            ),
            {
                "id": pending_upload_id,
                "account_id": account_id,
                "object_key": pending_object_key,
            },
        )
        db.commit()
    finally:
        generator.close()

    response = client.post(
        "/settings/account/delete",
        headers={"X-CSRF-Token": csrf},
        json={"currentPassword": "secure-password-123"},
    )
    assert response.status_code == 202
    db, generator = _session(client)
    try:
        assert process_privacy_requests(
            db,
            Settings(database_url="sqlite://"),
            media_storage=storage,
        ) == 1
        assert process_privacy_requests(
            db,
            Settings(database_url="sqlite://"),
            media_storage=storage,
        ) == 0
        assert db.execute(
            text("SELECT account_state FROM accounts WHERE id = :account_id"),
            {"account_id": account_id},
        ).scalar_one() == "deleted"
        anonymized = db.execute(
            text(
                """
                SELECT email, identifier, date_of_birth, emergency_contact_name,
                       emergency_contact_phone_e164
                FROM accounts WHERE id = :account_id
                """
            ),
            {"account_id": account_id},
        ).mappings().one()
        assert anonymized["email"] is None
        assert anonymized["identifier"].startswith("deleted-")
        assert str(anonymized["date_of_birth"]) == "1970-01-01"
        assert anonymized["emergency_contact_name"] is None
        assert anonymized["emergency_contact_phone_e164"] is None
        profile = db.execute(
            text(
                """
                SELECT username, display_name, bio, photos, area, latitude,
                       live_latitude, totp_secret, two_factor_enabled
                FROM profiles WHERE account_id = :account_id
                """
            ),
            {"account_id": account_id},
        ).mappings().one()
        assert profile["username"].startswith("deleted_")
        assert profile["display_name"] == ""
        assert profile["bio"] == ""
        assert profile["photos"] == "[]"
        assert profile["area"] == ""
        assert profile["latitude"] is None
        assert profile["live_latitude"] is None
        assert profile["totp_secret"] is None
        assert not profile["two_factor_enabled"]
        assert db.execute(
            text("SELECT status FROM privacy_requests WHERE id = :request_id"),
            {"request_id": response.json()["requestId"]},
        ).scalar_one() == "completed"
        assert db.execute(
            text("SELECT COUNT(*) FROM profiles WHERE account_id = :account_id"),
            {"account_id": account_id},
        ).scalar_one() == 1
        assert db.execute(
            text("SELECT COUNT(*) FROM media_objects WHERE account_id = :account_id"),
            {"account_id": account_id},
        ).scalar_one() == 0
        assert db.execute(
            text("SELECT COUNT(*) FROM media_upload_intents WHERE account_id = :account_id"),
            {"account_id": account_id},
        ).scalar_one() == 0
    finally:
        generator.close()
    assert object_key not in storage.objects
    assert pending_object_key not in storage.objects
    assert client.get("/settings/sessions").status_code == 401


def test_account_deletion_purges_dojah_identity_files_and_session_references(
    api_client,
    monkeypatch,
) -> None:
    client, _ = api_client
    account_id = _create_viewer(client, monkeypatch)
    csrf = client.cookies["flingra_csrf"]
    storage = client.app.state.media_storage
    verification_id = uuid.uuid4().hex
    media_id = uuid.uuid4().hex
    object_key = f"accounts/{account_id}/dojah/{media_id}"
    storage.put(object_key, b"private identity image", "image/jpeg")
    db, generator = _session(client)
    try:
        db.execute(
            text(
                """
                INSERT INTO media_objects
                    (id, account_id, purpose, object_key, content_type, size_bytes, sha256)
                VALUES (:id, :account_id, 'dojah-identity-document', :object_key, 'image/jpeg', 22, 'hash')
                """
            ),
            {"id": media_id, "account_id": account_id, "object_key": object_key},
        )
        db.execute(
            text(
                """
                INSERT INTO dojah_verifications (
                    id, account_id, local_reference, dojah_reference, ucode,
                    document_type, status, previous_document_status, consent_version,
                    consented_at, document_media_id
                )
                VALUES (
                    :id, :account_id, :reference, 'provider-ref', 'secret-ucode',
                    'NIN', 'verified', 'unverified', 'dojah-disclosure-v1',
                    CURRENT_TIMESTAMP, :media_id
                )
                """
            ),
            {
                "id": verification_id,
                "account_id": account_id,
                "reference": f"flingra-{verification_id}",
                "media_id": media_id,
            },
        )
        db.commit()
    finally:
        generator.close()

    deletion = client.post(
        "/settings/account/delete",
        headers={"X-CSRF-Token": csrf},
        json={"currentPassword": "secure-password-123"},
    )
    assert deletion.status_code == 202
    db, generator = _session(client)
    try:
        assert process_privacy_requests(
            db,
            Settings(database_url="sqlite://"),
            media_storage=storage,
        ) == 1
        assert object_key not in storage.objects
        assert db.execute(
            text("SELECT COUNT(*) FROM media_objects WHERE id = :id"),
            {"id": media_id},
        ).scalar_one() == 0
        verification = db.execute(
            text(
                """
                SELECT local_reference, dojah_reference, ucode, document_media_id,
                       result_reason
                FROM dojah_verifications WHERE id = :id
                """
            ),
            {"id": verification_id},
        ).mappings().one()
        assert verification["local_reference"] == verification_id
        assert verification["dojah_reference"] is None
        assert verification["ucode"] is None
        assert verification["document_media_id"] is None
        assert verification["result_reason"] == "account_deleted"
    finally:
        generator.close()


def test_posts_require_owned_media_and_status_expires(api_client, monkeypatch) -> None:
    client, _ = api_client
    account_id = _create_viewer(client, monkeypatch)
    csrf = client.cookies["flingra_csrf"]
    db, generator = _session(client)
    photo_urls = []
    try:
        db.execute(
            text("UPDATE profiles SET identity = 'woman' WHERE account_id = :account_id"),
            {"account_id": account_id},
        )
        db.execute(
            text("UPDATE accounts SET gender = 'woman' WHERE id = :account_id"),
            {"account_id": account_id},
        )
        for _ in range(3):
            media_id = uuid.uuid4().hex
            photo_urls.append(f"/media/{media_id}")
            db.execute(
                text(
                    """
                    INSERT INTO media_objects (
                        id, account_id, purpose, object_key, content_type, size_bytes, sha256
                    )
                    VALUES (:id, :account_id, 'profile-photo', :object_key, 'image/jpeg', 1, 'test')
                    """
                ),
                {
                    "id": media_id,
                    "account_id": account_id,
                    "object_key": f"accounts/{account_id}/test/{media_id}",
                },
            )
        db.commit()
    finally:
        generator.close()

    assert client.get("/profiles/me").json()["canCreateContent"] is True
    post = client.post(
        "/posts",
        headers={"X-CSRF-Token": csrf},
        json={"photos": photo_urls, "caption": "A test post"},
    )
    assert post.status_code == 201
    assert post.json()["photos"] == photo_urls
    unowned_video = client.post(
        "/posts",
        headers={"X-CSRF-Token": csrf},
        json={"video": "https://cdn.example.test/video.mp4"},
    )
    assert unowned_video.status_code == 400
    assert unowned_video.json()["error"]["code"] == "MEDIA_NOT_FOUND"
    upload = client.post(
        "/media/videos?purpose=post",
        headers={"X-CSRF-Token": csrf},
        files={"file": ("post.mp4", b"\x00\x00\x00\x18ftypisom", "video/mp4")},
    )
    assert upload.status_code == 201, upload.json()
    video_post = client.post(
        "/posts",
        headers={"X-CSRF-Token": csrf},
        json={"video": upload.json()["url"], "caption": "A video post"},
    )
    assert video_post.status_code == 201, video_post.json()
    assert video_post.json()["video"] == upload.json()["url"]

    image = Image.new("RGB", (4, 4), "red")
    image_bytes = io.BytesIO()
    image.save(image_bytes, format="PNG")
    status = client.post(
        "/statuses",
        headers={"X-CSRF-Token": csrf},
        files={"file": ("status.png", image_bytes.getvalue(), "image/png")},
    )
    assert status.status_code == 201
    assert status.json()["kind"] == "image"
    assert len(client.get("/statuses/nearby").json()) == 1


def test_men_cannot_create_posts_videos_statuses_or_profile_videos(api_client, monkeypatch) -> None:
    client, _ = api_client
    account_id = _create_viewer(client, monkeypatch)
    csrf = client.cookies["flingra_csrf"]
    headers = {"X-CSRF-Token": csrf}

    assert client.get("/profiles/me").json()["canCreateContent"] is False
    photo = client.post(
        "/media/photos",
        headers=headers,
        files={"file": ("profile.png", b"not-an-image", "image/png")},
    )
    assert photo.status_code == 403
    assert photo.json()["error"]["code"] == "CONTENT_CREATION_RESTRICTED"

    post = client.post("/posts", headers=headers, json={"photos": []})
    assert post.status_code == 403
    assert post.json()["error"]["code"] == "CONTENT_CREATION_RESTRICTED"

    video = client.post(
        "/media/videos?purpose=profile",
        headers=headers,
        files={"file": ("profile.mp4", b"\x00\x00\x00\x18ftypisom", "video/mp4")},
    )
    assert video.status_code == 403
    assert video.json()["error"]["code"] == "CONTENT_CREATION_RESTRICTED"

    status = client.post(
        "/statuses",
        headers=headers,
        files={"file": ("status.png", b"not-an-image", "image/png")},
    )
    assert status.status_code == 403
    assert status.json()["error"]["code"] == "CONTENT_CREATION_RESTRICTED"

    profile_update = client.patch(
        "/profiles/me",
        headers=headers,
        json={"videos": []},
    )
    assert profile_update.status_code == 403
    assert profile_update.json()["error"]["code"] == "CONTENT_CREATION_RESTRICTED"

    changed_identity = client.patch(
        "/profiles/me",
        headers=headers,
        json={"identity": "woman"},
    )
    assert changed_identity.status_code == 200
    assert changed_identity.json()["canCreateContent"] is False
    still_restricted = client.post("/posts", headers=headers, json={"photos": []})
    assert still_restricted.status_code == 403

    db, generator = _session(client)
    try:
        assert db.execute(
            text("SELECT COUNT(*) FROM media_objects WHERE account_id = :account_id"),
            {"account_id": account_id},
        ).scalar_one() == 0
    finally:
        generator.close()


def test_subscription_catalog_and_status_are_backend_owned(api_client, monkeypatch) -> None:
    client, _ = api_client
    _create_viewer(client, monkeypatch)

    plans = client.get("/subscriptions/plans")
    assert plans.status_code == 200
    assert [plan["id"] for plan in plans.json()] == ["vip-weekly", "vip-monthly", "vip-yearly"]
    assert plans.json()[0]["priceNaira"] == 3500
    assert client.get("/subscriptions/me").json() == {"tier": "free", "expiresAt": None}

    purchase = client.post(
        "/subscriptions",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
        json={"planId": "vip-weekly"},
    )
    assert purchase.status_code == 409
    assert purchase.json()["error"]["code"] == "INSUFFICIENT_BALANCE"


def test_paid_photo_post_masks_media_and_unlocks_wallet_once(api_client, monkeypatch) -> None:
    creator_client, _ = api_client
    creator_id = _create_viewer(creator_client, monkeypatch, sex="woman")
    media_id = "b" * 32
    media_url = f"/media/{media_id}"
    db, generator = _session(creator_client)
    try:
        db.execute(
            text(
                """
                UPDATE profiles
                SET discoverable_by = 'men', wants_to_discover = 'men', photos = :photos
                WHERE account_id = :account_id
                """
            ),
            {"account_id": creator_id, "photos": json.dumps([media_url])},
        )
        db.execute(
            text(
                """
                INSERT INTO media_objects (
                    id, account_id, purpose, object_key, content_type, size_bytes
                )
                VALUES (:id, :account_id, 'profile-photo', :object_key, 'image/jpeg', 10)
                """
            ),
            {
                "id": media_id,
                "account_id": creator_id,
                "object_key": f"accounts/{creator_id}/profile-photos/{media_id}",
            },
        )
        db.commit()
    finally:
        generator.close()

    creator_post = creator_client.post(
        "/posts",
        headers={"X-CSRF-Token": creator_client.cookies["flingra_csrf"]},
        json={"photos": [media_url], "visibility": "public", "priceNaira": 500},
    )
    assert creator_post.status_code == 201
    post_id = creator_post.json()["id"]
    assert creator_post.json()["photos"] == [media_url]
    assert creator_post.json()["priceNaira"] == 500

    buyer_client = TestClient(creator_client.app)
    signup = buyer_client.post(
        "/auth/signup",
        json={
            "sex": "man",
            "username": "paidpostbuyer",
            "identifier": "paidpostbuyer@example.test",
            "password": "secure-password-123",
            "dateOfBirth": "1990-02-10",
            "acceptedTerms": True,
        },
    )
    assert signup.status_code == 201
    buyer_id = buyer_client.get("/auth/session").json()["accountId"]
    db, generator = _session(creator_client)
    try:
        db.execute(
            text("UPDATE accounts SET email_verified = TRUE WHERE id = :account_id"),
            {"account_id": buyer_id},
        )
        db.execute(
            text(
                """
                UPDATE profiles
                SET identity = 'man', discoverable_by = 'women', wants_to_discover = 'women',
                    onboarding_complete = TRUE, moderation_status = 'approved',
                    document_verification = 'verified'
                WHERE account_id = :account_id
                """
            ),
            {"account_id": buyer_id},
        )
        db.execute(
            text(
                "INSERT INTO wallet_accounts (account_id, balance_kobo) VALUES (:id, 100000)"
            ),
            {"id": buyer_id},
        )
        db.commit()
    finally:
        generator.close()

    listing = buyer_client.get(f"/posts/profile/{creator_id}")
    assert listing.status_code == 200
    locked_post = next(item for item in listing.json() if item["id"] == post_id)
    assert locked_post["locked"] is True
    assert locked_post["unlocked"] is False
    assert locked_post["photos"] == []
    assert locked_post["photoCount"] == 1

    blocked_media = buyer_client.get(media_url, follow_redirects=False)
    assert blocked_media.status_code == 404
    csrf = {"X-CSRF-Token": buyer_client.cookies["flingra_csrf"]}
    unlocked = buyer_client.post(f"/posts/{post_id}/unlock", headers=csrf)
    assert unlocked.status_code == 200
    assert unlocked.json()["photos"] == [media_url]
    assert unlocked.json()["unlocked"] is True
    assert buyer_client.get("/wallet/balance").json()["balanceNaira"] == 500
    assert creator_client.get("/wallet/balance").json()["balanceNaira"] == 500

    repeated = buyer_client.post(f"/posts/{post_id}/unlock", headers=csrf)
    assert repeated.status_code == 200
    assert buyer_client.get("/wallet/balance").json()["balanceNaira"] == 500
    assert creator_client.get("/wallet/balance").json()["balanceNaira"] == 500
    assert buyer_client.get(media_url, follow_redirects=False).status_code == 307

    buyer_client.close()


def test_wallet_gift_purchase_and_vip_subscription_use_atomic_ledger(api_client, monkeypatch) -> None:
    client, _ = api_client
    account_id = _create_viewer(client, monkeypatch)
    db, generator = _session(client)
    try:
        db.execute(
            text(
                "INSERT INTO wallet_accounts (account_id, balance_kobo) VALUES (:account_id, 1000000)"
            ),
            {"account_id": account_id},
        )
        db.commit()
    finally:
        generator.close()
    csrf = client.cookies["flingra_csrf"]

    bought = client.post(
        "/wallet/gifts/buy",
        headers={"X-CSRF-Token": csrf},
        json={"giftTypeId": "rose", "quantity": 2},
    )
    assert bought.status_code == 200
    assert bought.json() == {"balanceNaira": 9000}
    assert client.get("/wallet/gifts/owned").json() == [
        {
            "gift": {
                "id": "rose",
                "name": "Rose",
                "emoji": "🌹",
                "priceNaira": 500,
            },
            "quantity": 2,
        }
    ]

    vip = client.post(
        "/subscriptions",
        headers={"X-CSRF-Token": csrf},
        json={"planId": "vip-weekly"},
    )
    assert vip.status_code == 201
    assert vip.json()["tier"] == "vip"
    assert client.get("/wallet/balance").json() == {"balanceNaira": 5500}
    assert [row["type"] for row in client.get("/wallet/transactions").json()] == [
        "vip-subscription",
        "gift-purchase",
    ]


def test_sending_gift_enqueues_recipient_notification(api_client, monkeypatch) -> None:
    client, _ = api_client
    sender_id = _create_viewer(client, monkeypatch)
    recipient_id = _create_candidate(client)
    db, generator = _session(client)
    try:
        db.execute(
            text(
                """
                INSERT INTO gift_inventory (account_id, gift_type_id, quantity)
                VALUES (:account_id, 'rose', 1)
                """
            ),
            {"account_id": sender_id},
        )
        db.commit()
    finally:
        generator.close()

    sent = client.post(
        "/wallet/gifts/rose/spend",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
        json={"recipientId": recipient_id},
    )

    assert sent.status_code == 200
    db, generator = _session(client)
    try:
        event = db.execute(
            text(
                """
                SELECT event_type, payload_json FROM realtime_events
                WHERE recipient_id = :recipient_id
                ORDER BY id DESC LIMIT 1
                """
            ),
            {"recipient_id": recipient_id},
        ).mappings().one()
    finally:
        generator.close()
    assert event["event_type"] == "wallet.gift_received"
    payload = json.loads(event["payload_json"])
    assert payload["giftId"] == sent.json()["giftId"]
    assert payload["giftName"] == "Rose"
    assert payload["giftEmoji"] == "🌹"


def test_expired_vip_is_treated_as_free_for_profile_and_chat_access(api_client, monkeypatch) -> None:
    client, _ = api_client
    _create_viewer(client, monkeypatch)
    target_id = _create_candidate(client)
    db, generator = _session(client)
    try:
        db.execute(
            text(
                """
                UPDATE profiles
                SET subscription_tier = 'vip', vip_expires_at = :expires_at
                WHERE account_id = :target_id
                """
            ),
            {
                "target_id": target_id,
                "expires_at": datetime.now(UTC).replace(tzinfo=None) - timedelta(days=1),
            },
        )
        db.commit()
    finally:
        generator.close()

    profile = client.get(f"/profiles/{target_id}")
    assert profile.status_code == 200
    assert profile.json()["subscriptionTier"] == "free"

    interest = client.post(
        "/chat/interests",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
        json={"targetId": target_id},
    )
    assert interest.status_code == 201


def test_expired_vip_viewer_cannot_access_active_vip_chat(api_client, monkeypatch) -> None:
    client, _ = api_client
    viewer_id = _create_viewer(client, monkeypatch)
    target_id = _create_candidate(client)
    db, generator = _session(client)
    try:
        db.execute(
            text(
                """
                UPDATE profiles
                SET subscription_tier = 'vip', vip_expires_at = :expires_at
                WHERE account_id = :account_id
                """
            ),
            {
                "account_id": viewer_id,
                "expires_at": datetime.now(UTC).replace(tzinfo=None) - timedelta(days=1),
            },
        )
        db.execute(
            text(
                """
                UPDATE profiles
                SET subscription_tier = 'vip', vip_expires_at = :expires_at
                WHERE account_id = :account_id
                """
            ),
            {
                "account_id": target_id,
                "expires_at": datetime.now(UTC).replace(tzinfo=None) + timedelta(days=1),
            },
        )
        db.commit()
    finally:
        generator.close()

    response = client.post(
        "/chat/interests",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
        json={"targetId": target_id},
    )
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "VIP_REQUIRED"
    assert client.get("/subscriptions/me").json() == {"tier": "free", "expiresAt": None}


def test_gift_redemption_credits_wallet_only_once(api_client, monkeypatch) -> None:
    client, _ = api_client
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
        db.commit()
    finally:
        generator.close()
    target_id = _create_candidate(client)
    gift_id = uuid.uuid4().hex
    db, generator = _session(client)
    try:
        db.execute(
            text(
                """
                INSERT INTO received_gifts (
                    id, recipient_id, sender_id, gift_type_id, value_kobo, redeemed
                )
                VALUES (:id, :recipient_id, :sender_id, 'rose', 50000, FALSE)
                """
            ),
            {"id": gift_id, "recipient_id": account_id, "sender_id": target_id},
        )
        db.commit()
    finally:
        generator.close()

    headers = {"X-CSRF-Token": client.cookies["flingra_csrf"]}
    first = client.post(f"/wallet/gifts/{gift_id}/redeem", headers=headers)
    second = client.post(f"/wallet/gifts/{gift_id}/redeem", headers=headers)

    assert first.status_code == 204
    assert second.status_code == 409
    assert client.get("/wallet/balance").json() == {"balanceNaira": 500}
    assert len(client.get("/wallet/transactions").json()) == 1


def test_unsupported_chat_attachment_and_malformed_video_are_rejected(api_client, monkeypatch) -> None:
    client, _ = api_client
    account_id = _create_viewer(client, monkeypatch)
    db, generator = _session(client)
    try:
        db.execute(
            text(
                """
                UPDATE accounts SET gender = 'woman' WHERE id = :account_id
                """
            ),
            {"account_id": account_id},
        )
        db.commit()
    finally:
        generator.close()
    csrf = client.cookies["flingra_csrf"]

    chat_attachment = client.post(
        "/chat/attachments",
        headers={"X-CSRF-Token": csrf},
        files={"file": ("attachment.txt", b"x" * (1024 * 1024 + 1), "text/plain")},
    )
    video_upload = client.post(
        "/media/videos",
        headers={"X-CSRF-Token": csrf},
        files={"file": ("clip.mp4", b"video data", "video/mp4")},
    )

    assert chat_attachment.status_code == 415
    assert chat_attachment.json()["error"]["code"] == "UNSUPPORTED_MEDIA_TYPE"
    assert video_upload.status_code == 400
    assert video_upload.json()["error"]["code"] == "INVALID_VIDEO"
