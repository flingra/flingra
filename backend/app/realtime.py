import asyncio
import json
import logging
import time
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Request, WebSocket, WebSocketDisconnect
from redis.exceptions import RedisError
from sqlalchemy import text
from sqlalchemy import event as sqlalchemy_event
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.database import get_engine
from app.dependencies import db_session
from app.errors import ServiceUnavailable
from app.routes.auth import CurrentAccount
from app.security import generate_token, hash_token

logger = logging.getLogger("uvicorn.error")
router = APIRouter(tags=["realtime"])
EVENT_RETENTION = timedelta(days=7)
MAX_WS_PER_ACCOUNT = 5
WS_AUTH_RECHECK_SECONDS = 60
WS_DB_RECOVERY_SECONDS = 30
WS_FALLBACK_POLL_SECONDS = 5
WS_TICKET_TTL_SECONDS = 60
_WS_TICKET_PREFIX = "flingra:realtime:ws-ticket:"
_WS_CHANNEL_PREFIX = "flingra:realtime:account:"
_CONSUME_TICKET_SCRIPT = """
local account_id = redis.call('GET', KEYS[1])
if account_id then
  redis.call('DEL', KEYS[1])
end
return account_id
"""
_active_ws_counts: dict[str, int] = {}
DbSession = Annotated[Session, Depends(db_session)]


def _notify_after_commit(db: Session) -> None:
    recipient_ids = tuple(db.info.pop("realtime_recipients", ()))
    publisher = db.info.get("realtime_publisher")
    if recipient_ids and publisher is not None:
        publisher(recipient_ids)


def _clear_pending_notifications(db: Session) -> None:
    db.info.pop("realtime_recipients", None)


sqlalchemy_event.listen(Session, "after_commit", _notify_after_commit)
sqlalchemy_event.listen(Session, "after_rollback", _clear_pending_notifications)


def is_origin_allowed(
    origin: str | None,
    allowed_origins: list[str],
    *,
    request_scheme: str,
    request_netloc: str,
    require_allowlist: bool = False,
) -> bool:
    if require_allowlist:
        return origin is not None and origin in allowed_origins
    expected_scheme = "https" if request_scheme in {"https", "wss"} else "http"
    same_origin = origin == f"{expected_scheme}://{request_netloc}"
    return same_origin or origin in allowed_origins


def enqueue_realtime_event(
    db: Session,
    recipient_id: str,
    event_type: str,
    payload: dict[str, Any],
) -> None:
    db.info.setdefault("realtime_recipients", set()).add(recipient_id)
    db.execute(
        text(
            """
            INSERT INTO realtime_events (recipient_id, event_type, payload_json, created_at)
            VALUES (:recipient_id, :event_type, :payload_json, :created_at)
            """
        ),
        {
            "recipient_id": recipient_id,
            "event_type": event_type,
            "payload_json": json.dumps(payload, separators=(",", ":"), default=str),
            "created_at": datetime.now(UTC).replace(tzinfo=None),
        },
    )


async def publish_realtime_notifications(redis_client: Any, recipient_ids: tuple[str, ...]) -> None:
    try:
        pipeline = redis_client.pipeline(transaction=False)
        for recipient_id in recipient_ids:
            pipeline.publish(f"{_WS_CHANNEL_PREFIX}{recipient_id}", "changed")
        await pipeline.execute()
    except RedisError:
        logger.exception("Realtime event notification publish failed.")


@router.post("/realtime/ws-ticket")
async def create_realtime_websocket_ticket(
    account: CurrentAccount,
    request: Request,
) -> dict[str, Any]:
    redis_client = request.app.state.rate_limit_redis
    if redis_client is None:
        raise ServiceUnavailable("Realtime updates are unavailable.")

    ticket = generate_token()
    ticket_data = json.dumps(
        {"accountId": account.account_id, "sessionId": account["session_id"]},
        separators=(",", ":"),
    )
    try:
        stored = await redis_client.set(
            f"{_WS_TICKET_PREFIX}{hash_token(ticket)}",
            ticket_data,
            ex=WS_TICKET_TTL_SECONDS,
            nx=True,
        )
    except RedisError as exc:
        logger.exception("Realtime WebSocket ticket could not be stored.")
        raise ServiceUnavailable("Realtime updates are unavailable.") from exc
    if not stored:
        raise ServiceUnavailable("Realtime updates are unavailable.")
    return {"ticket": ticket, "expiresIn": WS_TICKET_TTL_SECONDS}


def _read_event_cursor(settings: Any, account_id: str) -> int:
    with Session(get_engine(settings), expire_on_commit=False) as db:
        return int(
            db.execute(
                text(
                    "SELECT COALESCE(MAX(id), 0) FROM realtime_events "
                    "WHERE recipient_id = :account_id"
                ),
                {"account_id": account_id},
            ).scalar_one()
        )


def _read_realtime_events(
    settings: Any,
    account_id: str,
    cursor: int,
) -> list[dict[str, Any]]:
    with Session(get_engine(settings), expire_on_commit=False) as db:
        rows = db.execute(
            text(
                """
                SELECT id, event_type, payload_json
                FROM realtime_events
                WHERE recipient_id = :account_id AND id > :cursor
                ORDER BY id
                LIMIT 100
                """
            ),
            {"account_id": account_id, "cursor": cursor},
        ).mappings()
        events = []
        for row in rows:
            payload = row["payload_json"]
            if isinstance(payload, str):
                payload = json.loads(payload)
            event_id = int(row["id"])
            events.append({"id": event_id, "type": row["event_type"], "data": payload})
        return events


def _authenticated_account_id(websocket: WebSocket, db: Session) -> str | None:
    settings = websocket.app.state.settings
    raw_token = websocket.cookies.get(settings.session_cookie_name)
    if not raw_token:
        return None
    row = db.execute(
        text(
            """
            SELECT a.id, a.date_of_birth
            FROM sessions s
            JOIN accounts a ON a.id = s.account_id
            WHERE s.session_token_hash = :token_hash
              AND s.revoked_at IS NULL AND s.expires_at > :now
              AND a.email_verified = TRUE AND a.account_state = 'active'
            """
        ),
        {
            "token_hash": hash_token(raw_token),
            "now": datetime.now(UTC).replace(tzinfo=None),
        },
    ).mappings().first()
    if row is None:
        return None
    birth_date = row["date_of_birth"]
    if isinstance(birth_date, str):
        birth_date = datetime.fromisoformat(birth_date).date()
    today = datetime.now(UTC).date()
    age = today.year - birth_date.year - ((today.month, today.day) < (birth_date.month, birth_date.day))
    return str(row["id"]) if age >= 21 else None


def _authenticate_websocket(websocket: WebSocket) -> str | None:
    with Session(get_engine(websocket.app.state.settings), expire_on_commit=False) as db:
        return _authenticated_account_id(websocket, db)


def _is_ticket_session_active(settings: Any, account_id: str, session_id: str) -> bool:
    with Session(get_engine(settings), expire_on_commit=False) as db:
        return db.execute(
            text(
                """
                SELECT 1
                FROM sessions s
                JOIN accounts a ON a.id = s.account_id
                WHERE s.id = :session_id
                  AND s.account_id = :account_id
                  AND s.revoked_at IS NULL
                  AND s.expires_at > :now
                  AND a.email_verified = TRUE
                  AND a.account_state = 'active'
                """
            ),
            {
                "session_id": session_id,
                "account_id": account_id,
                "now": datetime.now(UTC).replace(tzinfo=None),
            },
        ).first() is not None


@router.get("/realtime/events")
def list_realtime_events(
    account: CurrentAccount,
    db: DbSession,
    after: int | None = Query(default=None, ge=0),
) -> dict[str, Any]:
    if after is None:
        cursor = int(
            db.execute(
                text("SELECT COALESCE(MAX(id), 0) FROM realtime_events WHERE recipient_id = :account_id"),
                {"account_id": account.account_id},
            ).scalar_one()
        )
        return {"events": [], "cursor": cursor}

    rows = db.execute(
        text(
            """
            SELECT id, event_type, payload_json
            FROM realtime_events
            WHERE recipient_id = :account_id AND id > :cursor
            ORDER BY id
            LIMIT 100
            """
        ),
        {"account_id": account.account_id, "cursor": after},
    ).mappings()
    events = []
    cursor = after
    for row in rows:
        cursor = int(row["id"])
        payload = row["payload_json"]
        if isinstance(payload, str):
            payload = json.loads(payload)
        events.append({"id": cursor, "type": row["event_type"], "data": payload})
    return {"events": events, "cursor": cursor}


@router.websocket("/realtime/ws")
async def realtime_events(websocket: WebSocket) -> None:
    settings = websocket.app.state.settings
    origin = websocket.headers.get("origin")
    if not is_origin_allowed(
        origin,
        settings.allowed_origins,
        request_scheme=websocket.url.scheme,
        request_netloc=websocket.url.netloc,
        require_allowlist=settings.require_origin_allowlist,
    ):
        await websocket.close(code=4403)
        return
    cursor_text = websocket.query_params.get("after")
    try:
        cursor = max(0, int(cursor_text)) if cursor_text is not None else None
    except ValueError:
        await websocket.close(code=4400)
        return

    redis_client = websocket.app.state.rate_limit_redis
    offered_protocols = {
        value.strip()
        for value in websocket.headers.get("sec-websocket-protocol", "").split(",")
        if value.strip()
    }
    ticket_protocol = next(
        (value for value in offered_protocols if value.startswith("ticket.")),
        None,
    )
    ticket = ticket_protocol.removeprefix("ticket.") if ticket_protocol else None
    if ticket is not None and "flingra.realtime.v1" not in offered_protocols:
        await websocket.close(code=4400)
        return
    if ticket is not None:
        if redis_client is None:
            await websocket.close(code=4401)
            return
        try:
            ticket_data = await redis_client.eval(
                _CONSUME_TICKET_SCRIPT,
                1,
                f"{_WS_TICKET_PREFIX}{hash_token(ticket)}",
            )
        except RedisError:
            logger.exception("Realtime WebSocket ticket validation failed.")
            await websocket.close(code=1013)
            return
        if isinstance(ticket_data, bytes):
            ticket_data = ticket_data.decode()
        try:
            ticket_payload = json.loads(ticket_data) if ticket_data else {}
        except json.JSONDecodeError:
            ticket_payload = {}
        account_id = ticket_payload.get("accountId") if isinstance(ticket_payload, dict) else None
        session_id = ticket_payload.get("sessionId") if isinstance(ticket_payload, dict) else None
        if not isinstance(account_id, str) or not isinstance(session_id, str):
            await websocket.close(code=4401)
            return
    else:
        account_id = await run_in_threadpool(_authenticate_websocket, websocket)
        session_id = None
    if account_id is None:
        await websocket.close(code=4401)
        return

    if _active_ws_counts.get(account_id, 0) >= MAX_WS_PER_ACCOUNT:
        await websocket.close(code=4429)
        return
    _active_ws_counts[account_id] = _active_ws_counts.get(account_id, 0) + 1
    pubsub = None
    try:
        if redis_client is not None:
            try:
                pubsub = redis_client.pubsub()
                await pubsub.subscribe(f"{_WS_CHANNEL_PREFIX}{account_id}")
            except RedisError:
                logger.exception("Realtime WebSocket Redis subscription failed.")
                if pubsub is not None:
                    try:
                        await pubsub.aclose()
                    except RedisError:
                        logger.exception("Realtime WebSocket Redis subscription cleanup failed.")
                pubsub = None
        if cursor is None:
            cursor = await run_in_threadpool(_read_event_cursor, settings, account_id)
        await websocket.accept(
            subprotocol="flingra.realtime.v1" if ticket is not None else None,
        )
        last_sync = time.monotonic() - WS_DB_RECOVERY_SECONDS
        last_auth_check = last_sync
        while True:
            if pubsub is not None:
                try:
                    message = await pubsub.get_message(
                        ignore_subscribe_messages=True,
                        timeout=5,
                    )
                except RedisError:
                    logger.exception("Realtime WebSocket Redis subscription was lost.")
                    try:
                        await pubsub.aclose()
                    except RedisError:
                        logger.exception("Realtime WebSocket Redis subscription cleanup failed.")
                    pubsub = None
                    message = None
            else:
                await asyncio.sleep(WS_FALLBACK_POLL_SECONDS)
                message = None

            now = time.monotonic()
            if message is not None or now - last_sync >= WS_DB_RECOVERY_SECONDS or pubsub is None:
                while True:
                    rows = await run_in_threadpool(
                        _read_realtime_events,
                        settings,
                        account_id,
                        cursor,
                    )
                    for row in rows:
                        cursor = row["id"]
                        await websocket.send_json(row)
                    if len(rows) < 100:
                        break
                last_sync = now

            if now - last_auth_check >= WS_AUTH_RECHECK_SECONDS:
                if session_id is None:
                    authenticated = await run_in_threadpool(
                        _authenticate_websocket,
                        websocket,
                    ) == account_id
                else:
                    authenticated = await run_in_threadpool(
                        _is_ticket_session_active,
                        settings,
                        account_id,
                        session_id,
                    )
                if not authenticated:
                    await websocket.close(code=4401)
                    return
                last_auth_check = now
    except WebSocketDisconnect:
        return
    except (SQLAlchemyError, json.JSONDecodeError):
        logger.exception("Realtime websocket failed for account %s.", account_id)
        try:
            await websocket.close(code=1011)
        except RuntimeError:
            return
    finally:
        if pubsub is not None:
            try:
                await pubsub.aclose()
            except RedisError:
                logger.exception("Realtime WebSocket Redis subscription cleanup failed.")
        remaining = _active_ws_counts.get(account_id, 1) - 1
        if remaining <= 0:
            _active_ws_counts.pop(account_id, None)
        else:
            _active_ws_counts[account_id] = remaining
