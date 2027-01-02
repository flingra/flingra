import logging
import time
from collections.abc import Awaitable, Callable
from http.cookies import SimpleCookie
from typing import Any

from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool
from starlette.requests import Request

from app.audit import record_audit_event
from app.config import Settings
from app.database import get_engine
from app.errors import ServiceUnavailable
from app.middleware import trusted_client_address
from app.security import hash_token

logger = logging.getLogger("uvicorn.error")
ASGIMessage = dict[str, Any]
ASGIReceive = Callable[[], Awaitable[ASGIMessage]]
ASGISend = Callable[[ASGIMessage], Awaitable[None]]


class MonitoredActionAuditMiddleware:
    def __init__(self, app: Callable[..., Awaitable[None]], settings: Settings) -> None:
        self.app = app
        self.settings = settings

    async def __call__(self, scope: dict[str, Any], receive: ASGIReceive, send: ASGISend) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        status_code = 500
        started_at = time.perf_counter()

        async def capture_status(message: ASGIMessage) -> None:
            nonlocal status_code
            if message["type"] == "http.response.start":
                status_code = int(message["status"])
            await send(message)

        try:
            await self.app(scope, receive, capture_status)
        finally:
            duration_ms = round((time.perf_counter() - started_at) * 1000)
            await run_in_threadpool(self._record_action, scope, receive, status_code, duration_ms)

    def _record_action(
        self,
        scope: dict[str, Any],
        receive: ASGIReceive,
        status_code: int,
        duration_ms: int,
    ) -> None:
        if str(scope.get("path", "")).startswith("/admin/"):
            return
        headers = {
            key.lower().decode("latin-1"): value.decode("latin-1")
            for key, value in scope.get("headers", [])
        }
        cookie = SimpleCookie()
        cookie.load(headers.get("cookie", ""))
        morsel = cookie.get(self.settings.session_cookie_name)
        if morsel is None:
            return

        try:
            engine = getattr(scope["app"].state, "monitoring_engine", None) or get_engine(self.settings)
            with Session(engine) as db:
                session = db.execute(
                    text(
                        """
                        SELECT s.account_id, s.id AS session_id, s.device_label
                        FROM sessions s
                        JOIN monitored_accounts m ON m.account_id = s.account_id
                        WHERE s.session_token_hash = :token_hash
                          AND s.revoked_at IS NULL
                          AND s.expires_at > CURRENT_TIMESTAMP
                          AND m.enabled = TRUE
                        """
                    ),
                    {"token_hash": hash_token(morsel.value)},
                ).mappings().first()
                if session is None:
                    return
                account_id = str(session["account_id"])
                route = scope.get("route")
                route_template = getattr(route, "path", None) or scope.get("path", "/")
                request = Request(scope, receive)
                record_audit_event(
                    db,
                    request,
                    event_type="user.monitored_action",
                    actor_type="user",
                    actor_id=str(account_id),
                    subject_account_id=str(account_id),
                    outcome="success" if status_code < 400 else "failure",
                    metadata={
                        "method": scope.get("method", "UNKNOWN"),
                        "route": str(route_template)[:200],
                        "statusCode": status_code,
                        "durationMs": duration_ms,
                        "clientIp": trusted_client_address(
                            scope,
                            self.settings.trusted_proxy_cidrs,
                        )[:64],
                        "userAgent": headers.get("user-agent", "")[:255] or None,
                        "sessionId": str(session["session_id"]),
                        "deviceLabel": str(session["device_label"] or "Unknown device"),
                    },
                )
                db.commit()
        except (SQLAlchemyError, ServiceUnavailable):
            logger.exception("Could not persist monitored user action metadata.")
