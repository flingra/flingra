from __future__ import annotations

import asyncio
import json
import uuid

import pytest
from sqlalchemy import text
from starlette.websockets import WebSocketDisconnect

from app.dependencies import db_session
from app.realtime import enqueue_realtime_event, is_origin_allowed
from app.security import hash_token
from app import realtime
from test_discovery import _create_viewer


class FakeTicketRedis:
    def __init__(self) -> None:
        self.values: dict[str, str] = {}

    async def set(self, key: str, value: str, *, ex: int, nx: bool) -> str | None:
        assert ex == realtime.WS_TICKET_TTL_SECONDS
        assert nx
        if key in self.values:
            return None
        self.values[key] = value
        return "OK"


class FakeRealtimePubSub:
    async def subscribe(self, _channel: str) -> None:
        return None

    async def get_message(self, *, ignore_subscribe_messages: bool, timeout: int) -> None:
        assert ignore_subscribe_messages
        await asyncio.sleep(min(timeout, 0.01))
        return None

    async def aclose(self) -> None:
        return None


class FakeRealtimeRedis(FakeTicketRedis):
    def pubsub(self) -> FakeRealtimePubSub:
        return FakeRealtimePubSub()

    async def eval(self, _script: str, _key_count: int, key: str) -> str | None:
        return self.values.pop(key, None)


class FakePublishPipeline:
    def __init__(self) -> None:
        self.channels: list[str] = []

    def publish(self, channel: str, _message: str) -> FakePublishPipeline:
        self.channels.append(channel)
        return self

    async def execute(self) -> list[int]:
        return [1] * len(self.channels)


class FakePublishRedis:
    def __init__(self) -> None:
        self.pipeline_instance = FakePublishPipeline()

    def pipeline(self, *, transaction: bool) -> FakePublishPipeline:
        assert not transaction
        return self.pipeline_instance


def test_realtime_origin_uses_same_origin_when_no_allowlist_is_configured() -> None:
    assert is_origin_allowed(
        "https://flingra.onrender.com",
        [],
        request_scheme="wss",
        request_netloc="flingra.onrender.com",
    )
    assert not is_origin_allowed(
        "https://attacker.example.test",
        [],
        request_scheme="wss",
        request_netloc="flingra.onrender.com",
    )


def test_realtime_websocket_rejects_empty_origin_allowlist(api_client) -> None:
    client, _ = api_client
    client.app.state.settings.allowed_origins = []

    with pytest.raises(WebSocketDisconnect) as disconnect:
        with client.websocket_connect(
            "/realtime/ws",
            headers={"Origin": "https://attacker.example.test"},
        ):
            pass

    assert disconnect.value.code == 4403


def test_realtime_websocket_rejects_non_allowlisted_origin(api_client) -> None:
    client, _ = api_client
    client.app.state.settings.allowed_origins = ["https://app.example.test"]

    with pytest.raises(WebSocketDisconnect) as disconnect:
        with client.websocket_connect(
            "/realtime/ws",
            headers={"Origin": "https://attacker.example.test"},
        ):
            pass

    assert disconnect.value.code == 4403


def test_realtime_websocket_accepts_same_origin_when_allowlist_is_empty(api_client, monkeypatch) -> None:
    client, _ = api_client
    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    account_id = uuid.uuid4().hex
    session_token = uuid.uuid4().hex
    try:
        db.execute(
            text(
                """
                INSERT INTO accounts (
                    id, email, identifier, identifier_type, password_hash, date_of_birth,
                    gender, terms_version, privacy_version, email_verified, account_state
                )
                VALUES (:id, :email, :email, 'email', 'hash', '1995-02-10',
                        'woman', 'v1', 'v1', TRUE, 'active')
                """
            ),
            {"id": account_id, "email": f"{account_id}@example.test"},
        )
        db.execute(
            text(
                """
                INSERT INTO profiles (
                    account_id, display_name, bio, photos, age_range, interests, identity,
                    onboarding_complete, document_verification
                )
                VALUES (:id, 'Member', '', '[]', '25-30', '[]', 'woman', TRUE, 'pending')
                """
            ),
            {"id": account_id},
        )
        db.execute(
            text(
                """
                INSERT INTO sessions (id, account_id, session_token_hash, expires_at)
                VALUES (:id, :account_id, :token_hash, '2099-01-01')
                """
            ),
            {"id": uuid.uuid4().hex, "account_id": account_id, "token_hash": hash_token(session_token)},
        )
        db.commit()
        engine = db.get_bind()
    finally:
        generator.close()
    monkeypatch.setattr(realtime, "get_engine", lambda _settings: engine)
    client.cookies.set("flingra_session", session_token)

    with client.websocket_connect("/realtime/ws", headers={"Origin": "http://testserver"}):
        pass


def test_realtime_polling_returns_only_the_signed_in_members_events(api_client, monkeypatch) -> None:
    client, _ = api_client
    account_id = _create_viewer(client, monkeypatch)
    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    try:
        db.execute(
            text(
                """
                INSERT INTO realtime_events (recipient_id, event_type, payload_json, created_at)
                VALUES (:recipient_id, 'wallet.gift_received', '{"giftName":"Rose"}', '2025-01-01')
                """
            ),
            {"recipient_id": account_id},
        )
        db.execute(
            text(
                """
                INSERT INTO realtime_events (recipient_id, event_type, payload_json, created_at)
                VALUES ('another-account', 'wallet.gift_received', '{"giftName":"Other"}', '2025-01-01')
                """
            )
        )
        db.commit()
        own_event_id = db.execute(
            text("SELECT MAX(id) FROM realtime_events WHERE recipient_id = :account_id"),
            {"account_id": account_id},
        ).scalar_one()
    finally:
        generator.close()

    batch = client.get("/realtime/events?after=0")
    assert batch.status_code == 200
    assert batch.json() == {
        "events": [
            {
                "id": own_event_id,
                "type": "wallet.gift_received",
                "data": {"giftName": "Rose"},
            }
        ],
        "cursor": own_event_id,
    }
    initial = client.get("/realtime/events")
    assert initial.json() == {"events": [], "cursor": own_event_id}


def test_realtime_ticket_is_short_lived_and_bound_to_the_authenticated_session(api_client, monkeypatch) -> None:
    client, _ = api_client
    account_id = _create_viewer(client, monkeypatch)
    redis_client = FakeTicketRedis()
    client.app.state.rate_limit_redis = redis_client

    response = client.post(
        "/realtime/ws-ticket",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
    )

    assert response.status_code == 200
    ticket = response.json()["ticket"]
    assert response.json()["expiresIn"] == realtime.WS_TICKET_TTL_SECONDS
    ticket_data = redis_client.values[f"{realtime._WS_TICKET_PREFIX}{hash_token(ticket)}"]
    assert json.loads(ticket_data)["accountId"] == account_id
    assert json.loads(ticket_data)["sessionId"]


def test_realtime_notifications_publish_only_after_commit(api_client) -> None:
    client, _ = api_client
    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    published: list[tuple[str, ...]] = []
    db.info["realtime_publisher"] = published.append
    try:
        enqueue_realtime_event(db, "account-1", "chat.message", {"id": "message-1"})
        assert published == []
        db.commit()
        assert published == [("account-1",)]

        enqueue_realtime_event(db, "account-2", "chat.message", {"id": "message-2"})
        db.rollback()
        assert published == [("account-1",)]
    finally:
        generator.close()


def test_realtime_publish_batches_account_wakeups() -> None:
    redis_client = FakePublishRedis()
    asyncio.run(realtime.publish_realtime_notifications(redis_client, ("account-1", "account-2")))

    assert redis_client.pipeline_instance.channels == [
        f"{realtime._WS_CHANNEL_PREFIX}account-1",
        f"{realtime._WS_CHANNEL_PREFIX}account-2",
    ]


def test_websocket_uses_single_use_ticket_and_catches_up_from_cursor(api_client, monkeypatch) -> None:
    client, _ = api_client
    account_id = _create_viewer(client, monkeypatch)
    redis_client = FakeRealtimeRedis()
    client.app.state.rate_limit_redis = redis_client
    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    engine = db.get_bind()
    try:
        db.execute(
            text(
                """
                INSERT INTO realtime_events (recipient_id, event_type, payload_json, created_at)
                VALUES (:recipient_id, 'chat.message', '{}', '2025-01-01')
                """
            ),
            {"recipient_id": account_id},
        )
        db.commit()
        cursor = client.get("/realtime/events").json()["cursor"]
        db.execute(
            text(
                """
                INSERT INTO realtime_events (recipient_id, event_type, payload_json, created_at)
                VALUES (:recipient_id, 'chat.message', '{"id":"next"}', '2025-01-01')
                """
            ),
            {"recipient_id": account_id},
        )
        db.commit()
    finally:
        generator.close()
    monkeypatch.setattr(realtime, "get_engine", lambda _settings: engine)

    ticket_response = client.post(
        "/realtime/ws-ticket",
        headers={"X-CSRF-Token": client.cookies["flingra_csrf"]},
    )
    ticket = ticket_response.json()["ticket"]

    with client.websocket_connect(
        f"/realtime/ws?after={cursor}",
        headers={"Origin": "http://testserver"},
        subprotocols=["flingra.realtime.v1", f"ticket.{ticket}"],
    ) as websocket:
        assert websocket.accepted_subprotocol == "flingra.realtime.v1"
        event = websocket.receive_json()

    assert event["type"] == "chat.message"
    assert event["data"] == {"id": "next"}
    assert f"{realtime._WS_TICKET_PREFIX}{hash_token(ticket)}" not in redis_client.values
