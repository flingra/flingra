import base64
import hashlib
import hmac
import struct
import uuid
import zlib
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import text

from app.agora import create_rtc_token
from app.dependencies import db_session
from app.errors import ServiceUnavailable
from app.routes import auth, livestreams
from app.security import hash_password
from test_discovery import _create_candidate


def _session(client):
    generator = client.app.dependency_overrides[db_session]()
    return next(generator), generator


def _decode_agora_token(token: str) -> dict[str, object]:
    data = zlib.decompress(base64.b64decode(token[3:]))
    offset = 0

    def unpack_string() -> bytes:
        nonlocal offset
        length = struct.unpack_from("<H", data, offset)[0]
        offset += 2
        value = data[offset : offset + length]
        offset += length
        return value

    def unpack_uint16() -> int:
        nonlocal offset
        value = struct.unpack_from("<H", data, offset)[0]
        offset += 2
        return value

    def unpack_uint32() -> int:
        nonlocal offset
        value = struct.unpack_from("<I", data, offset)[0]
        offset += 4
        return value

    signature = unpack_string()
    signing_info = data[offset:]
    app_id = unpack_string().decode()
    issued_at = unpack_uint32()
    token_expiry = unpack_uint32()
    salt = unpack_uint32()
    services = unpack_uint16()
    decoded_services = []
    for _ in range(services):
        service_type = unpack_uint16()
        privilege_count = unpack_uint16()
        privileges = {unpack_uint16(): unpack_uint32() for _ in range(privilege_count)}
        channel = unpack_string().decode()
        uid = unpack_string().decode()
        decoded_services.append({"type": service_type, "privileges": privileges, "channel": channel, "uid": uid})
    return {
        "signature": signature,
        "signingInfo": signing_info,
        "appId": app_id,
        "issuedAt": issued_at,
        "tokenExpiry": token_expiry,
        "salt": salt,
        "services": decoded_services,
    }


def _configure_agora(client) -> None:
    client.app.state.settings.agora_app_id = "a" * 32
    client.app.state.settings.agora_app_certificate = SecretStr("b" * 32)


def test_live_stream_lifecycle_issues_restricted_agora_tokens(api_client, monkeypatch) -> None:
    client, delivered_codes = api_client
    monkeypatch.setattr(
        auth,
        "send_verification_code",
        lambda _settings, _recipient, code: delivered_codes.append(code),
    )
    signup = client.post(
        "/auth/signup",
        json={
            "sex": "woman",
            "username": "streamer",
            "identifier": "streamer@example.test",
            "password": "secure-password-123",
            "dateOfBirth": "1995-02-10",
            "acceptedTerms": True,
        },
    )
    assert signup.status_code == 201
    verified = client.post(
        "/auth/verify-contact",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
        json={"code": delivered_codes[0]},
    )
    assert verified.status_code == 200
    account_id = client.get("/auth/session").json()["accountId"]
    db, generator = _session(client)
    try:
        db.execute(
            text(
                """
                UPDATE profiles
                SET display_name = 'Streamer', photos = '[]', bio = '', interests = '[]',
                    onboarding_complete = TRUE, moderation_status = 'approved',
                    document_verification = 'verified'
                WHERE account_id = :account_id
                """
            ),
            {"account_id": account_id},
        )
        db.commit()
    finally:
        generator.close()

    _configure_agora(client)
    started = client.post(
        "/live-streams",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
        json={"title": "Test stream"},
    )
    assert started.status_code == 201, started.json()
    stream = started.json()
    assert stream["hostId"] == account_id
    assert stream["title"] == "Test stream"
    assert stream["appId"] == "a" * 32
    assert stream["channelName"] == f"flingra_stream_{stream['id']}"
    assert stream["uid"] == account_id
    claims = _decode_agora_token(stream["token"])
    assert claims["appId"] == "a" * 32
    assert claims["tokenExpiry"] == 3600
    signing_key = hmac.new(
        struct.pack("<I", claims["issuedAt"]),
        ("b" * 32).encode(),
        hashlib.sha256,
    ).digest()
    signing_key = hmac.new(
        struct.pack("<I", claims["salt"]),
        signing_key,
        hashlib.sha256,
    ).digest()
    assert hmac.compare_digest(
        claims["signature"],
        hmac.new(signing_key, claims["signingInfo"], hashlib.sha256).digest(),
    )
    assert claims["services"] == [
        {
            "type": 1,
            "privileges": {1: 3600, 2: 3600, 3: 3600},
            "channel": stream["channelName"],
            "uid": account_id,
        }
    ]
    assert client.get("/live-streams").json()[0]["id"] == stream["id"]
    assert client.get(f"/presence/{account_id}").json() == {
        "hasStatus": False,
        "isLive": True,
        "streamId": stream["id"],
    }

    ended = client.delete(
        f"/live-streams/{stream['id']}",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
    )
    assert ended.status_code == 204
    db, generator = _session(client)
    try:
        durable_state = db.execute(
            text("SELECT status, room_closed_at FROM live_streams WHERE id = :id"),
            {"id": stream["id"]},
        ).one()
        assert durable_state.status == "ended"
        assert durable_state.room_closed_at is not None
    finally:
        generator.close()
    assert client.get("/live-streams").json() == []
    assert client.get(f"/presence/{account_id}").json()["isLive"] is False

    next_stream = client.post(
        "/live-streams",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
        json={"title": "Worker cleanup"},
    )
    assert next_stream.status_code == 201, next_stream.json()
    db, generator = _session(client)
    try:
        db.execute(
            text(
                """
                UPDATE live_stream_participants
                SET last_seen_at = :last_seen
                WHERE stream_id = :stream_id AND account_id = :account_id
                """
            ),
            {
                "last_seen": datetime.now(UTC).replace(tzinfo=None) - timedelta(seconds=61),
                "stream_id": next_stream.json()["id"],
                "account_id": account_id,
            },
        )
        db.commit()
    finally:
        generator.close()
    db, generator = _session(client)
    try:
        assert livestreams.process_live_stream_lifecycle(db) == 1
        stream_status = db.execute(
            text("SELECT status, room_closed_at FROM live_streams WHERE id = :id"),
            {"id": next_stream.json()["id"]},
        ).one()
        assert stream_status.status == "ended"
        assert stream_status.room_closed_at is not None
    finally:
        generator.close()


def test_agora_token_requires_credentials(api_client) -> None:
    client, _ = api_client
    client.app.state.settings.agora_app_id = None
    client.app.state.settings.agora_app_certificate = None
    with pytest.raises(ServiceUnavailable):
        create_rtc_token(
            client.app.state.settings,
            channel_name="room",
            identity="account",
            can_publish=False,
        )


def test_livestream_join_capacity_presence_chat_and_gifts(api_client, monkeypatch) -> None:
    client, delivered_codes = api_client
    monkeypatch.setattr(
        auth,
        "send_verification_code",
        lambda _settings, _recipient, code: delivered_codes.append(code),
    )
    signup = client.post(
        "/auth/signup",
        json={
            "sex": "woman",
            "username": "hostuser",
            "identifier": "host@example.test",
            "password": "secure-password-123",
            "dateOfBirth": "1995-02-10",
            "acceptedTerms": True,
        },
    )
    assert signup.status_code == 201
    verified = client.post(
        "/auth/verify-contact",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
        json={"code": delivered_codes[0]},
    )
    assert verified.status_code == 200
    host_id = client.get("/auth/session").json()["accountId"]
    db, generator = _session(client)
    try:
        db.execute(
            text(
                """
                UPDATE profiles
                SET display_name = 'Host', photos = '[]', bio = '', interests = '[]',
                    discoverable_by = 'everyone', wants_to_discover = 'everyone',
                    onboarding_complete = TRUE, moderation_status = 'approved',
                    document_verification = 'verified'
                WHERE account_id = :account_id
                """
            ),
            {"account_id": host_id},
        )
        db.commit()
    finally:
        generator.close()

    _configure_agora(client)
    host_csrf = client.cookies["flingra_csrf"]
    started = client.post(
        "/live-streams",
        headers={"X-CSRF-Token": host_csrf},
        json={"title": "Community stream"},
    )
    assert started.status_code == 201, started.json()
    stream_id = started.json()["id"]

    def create_candidate() -> str:
        account_id = _create_candidate(
            client,
            identity="man",
            discoverable_by="women",
            wants_to_discover="women",
        )
        db, generator = _session(client)
        try:
            email = db.execute(
                text("SELECT email FROM accounts WHERE id = :id"),
                {"id": account_id},
            ).scalar_one()
            db.execute(
                text("UPDATE accounts SET password_hash = :password WHERE id = :id"),
                {"password": hash_password("candidate-password-123"), "id": account_id},
            )
            db.commit()
        finally:
            generator.close()
        return account_id

    first_guest_id = create_candidate()
    guest = TestClient(client.app)
    try:
        login = guest.post(
            "/auth/login",
            json={
                "identifier": f"{first_guest_id}@example.test",
                "password": "candidate-password-123",
            },
        )
        assert login.status_code == 200, login.json()
        guest_csrf = guest.cookies["flingra_csrf"]
        viewer_token = guest.post(
            f"/live-streams/{stream_id}/token",
            headers={"X-CSRF-Token": guest_csrf},
        )
        assert viewer_token.status_code == 200, viewer_token.json()
        viewer_claims = _decode_agora_token(viewer_token.json()["token"])
        viewer_service = viewer_claims["services"][0]
        assert viewer_service["privileges"] == {1: 3600}

        join_request = guest.post(
            f"/live-streams/{stream_id}/join-requests",
            headers={"X-CSRF-Token": guest_csrf},
        )
        assert join_request.status_code == 201, join_request.json()
        listed = client.get(f"/live-streams/{stream_id}/join-requests")
        assert listed.status_code == 200
        assert listed.json()[0]["id"] == join_request.json()["id"]
        accepted = client.patch(
            f"/live-streams/{stream_id}/join-requests/{join_request.json()['id']}",
            headers={"X-CSRF-Token": host_csrf},
            json={"accept": True},
        )
        assert accepted.status_code == 200, accepted.json()
        assert accepted.json()["status"] == "accepted"
        guest_token = guest.post(
            f"/live-streams/{stream_id}/token",
            headers={"X-CSRF-Token": guest_csrf},
        )
        claims = _decode_agora_token(guest_token.json()["token"])
        guest_service = claims["services"][0]
        assert guest_service["privileges"] == {1: 3600, 2: 3600, 3: 3600}
        assert {member["id"] for member in client.get(f"/live-streams/{stream_id}/participants").json()} == {
            host_id,
            first_guest_id,
        }

        db, generator = _session(client)
        try:
            db.execute(
                text(
                    """
                    INSERT INTO gift_inventory (account_id, gift_type_id, quantity)
                    VALUES (:account_id, 'rose', 1)
                    """
                ),
                {"account_id": first_guest_id},
            )
            db.commit()
        finally:
            generator.close()
        gift_message = guest.post(
            f"/live-streams/{stream_id}/messages",
            headers={"X-CSRF-Token": guest_csrf},
            json={"text": "sent rose", "kind": "gift", "giftId": "rose"},
        )
        assert gift_message.status_code == 201, gift_message.json()
        assert gift_message.json()["giftId"] == "rose"
        assert client.get(f"/live-streams/{stream_id}/messages").json()[-1]["kind"] == "gift"
    finally:
        guest.close()

    for _ in range(3):
        guest_id = create_candidate()
        request_id = uuid.uuid4().hex
        db, generator = _session(client)
        try:
            db.execute(
                text(
                    """
                    INSERT INTO live_stream_join_requests
                        (id, stream_id, requester_id, status)
                    VALUES (:id, :stream_id, :requester_id, 'pending')
                    """
                ),
                {"id": request_id, "stream_id": stream_id, "requester_id": guest_id},
            )
            db.commit()
        finally:
            generator.close()
        response = client.patch(
            f"/live-streams/{stream_id}/join-requests/{request_id}",
            headers={"X-CSRF-Token": host_csrf},
            json={"accept": True},
        )
        assert response.status_code == 200, response.json()

    full_candidate = create_candidate()
    full_request_id = uuid.uuid4().hex
    db, generator = _session(client)
    try:
        db.execute(
            text(
                """
                INSERT INTO live_stream_join_requests
                    (id, stream_id, requester_id, status)
                VALUES (:id, :stream_id, :requester_id, 'pending')
                """
            ),
            {
                "id": full_request_id,
                "stream_id": stream_id,
                "requester_id": full_candidate,
            },
        )
        db.commit()
    finally:
        generator.close()
    full = client.patch(
        f"/live-streams/{stream_id}/join-requests/{full_request_id}",
        headers={"X-CSRF-Token": host_csrf},
        json={"accept": True},
    )
    assert full.status_code == 409
    assert full.json()["error"]["code"] == "STREAM_FULL"
