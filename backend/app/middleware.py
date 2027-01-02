import hashlib
import ipaddress
import json
import logging
import uuid
from collections.abc import Awaitable, Callable
from typing import Any

from redis.exceptions import RedisError

logger = logging.getLogger("uvicorn.error")

ASGIMessage = dict[str, Any]
ASGIReceive = Callable[[], Awaitable[ASGIMessage]]
ASGISend = Callable[[ASGIMessage], Awaitable[None]]

SENSITIVE_ROUTE_LIMITS: dict[tuple[str, str], tuple[int, int]] = {
    ("POST", "/auth/signup"): (10, 60 * 60),
    ("POST", "/auth/login"): (30, 15 * 60),
    ("POST", "/auth/oauth/google"): (15, 15 * 60),
    ("POST", "/auth/verify-contact"): (30, 15 * 60),
    ("POST", "/auth/resend-code"): (10, 60 * 60),
    ("POST", "/auth/password/forgot"): (10, 60 * 60),
    ("POST", "/auth/password/reset"): (20, 60 * 60),
    ("POST", "/auth/2fa/email/request"): (10, 60 * 60),
    ("POST", "/auth/2fa/email/verify"): (20, 15 * 60),
    ("POST", "/auth/2fa/authenticator/setup"): (10, 60 * 60),
    ("POST", "/auth/2fa/authenticator/verify"): (15, 15 * 60),
    ("POST", "/realtime/ws-ticket"): (60, 60),
    ("POST", "/admin/auth/login"): (5, 15 * 60),
    ("POST", "/admin/auth/mfa/setup"): (10, 60 * 60),
    ("POST", "/admin/auth/mfa/enable"): (10, 15 * 60),
    ("POST", "/admin/auth/mfa/disable"): (10, 15 * 60),
    ("POST", "/admin/auth/password"): (10, 60 * 60),
    ("POST", "/media/photos"): (30, 60 * 60),
    ("POST", "/media/documents"): (5, 24 * 60 * 60),
    ("POST", "/identity-verification/dojah/start"): (5, 24 * 60 * 60),
    ("POST", "/webhooks/dojah"): (120, 60),
    ("POST", "/webhooks/paystack"): (120, 60),
    ("POST", "/media/videos"): (20, 60 * 60),
    ("POST", "/media/direct-uploads"): (20, 60 * 60),
    ("POST", "/media/direct-uploads/{media_id}/complete"): (40, 60 * 60),
    ("POST", "/chat/attachments"): (30, 60 * 60),
    ("POST", "/chat/interests"): (60, 60 * 60),
    ("POST", "/calls"): (20, 60 * 60),
    ("POST", "/calls/credits/purchase"): (10, 60 * 60),
    ("POST", "/videos/unlock"): (20, 60 * 60),
    ("POST", "/wallet/top-ups"): (10, 60 * 60),
    ("POST", "/wallet/top-ups/verify"): (30, 15 * 60),
    ("POST", "/safety/check-ins"): (5, 60 * 60),
    ("POST", "/safety/reports"): (20, 60 * 60),
    ("POST", "/safety/emergency-contacts"): (20, 60 * 60),
    ("POST", "/settings/data-export"): (5, 24 * 60 * 60),
    ("POST", "/settings/account/delete"): (5, 24 * 60 * 60),
    ("PUT", "/payout/bank-account"): (10, 60 * 60),
    ("POST", "/payouts"): (5, 60 * 60),
    ("POST", "/live-streams"): (5, 60 * 60),
    ("GET", "/discovery"): (180, 60),
    ("GET", "/discovery/map"): (180, 60),
}

_FIXED_WINDOW_SCRIPT = """
local current = tonumber(redis.call('GET', KEYS[1]) or '0')
if current >= tonumber(ARGV[1]) then
    return 0
end
current = redis.call('INCR', KEYS[1])
if current == 1 then
    redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2]))
end
return 1
"""

_SECURITY_HEADERS = (
    (b"x-content-type-options", b"nosniff"),
    (b"x-frame-options", b"DENY"),
    (b"referrer-policy", b"no-referrer"),
    (b"cache-control", b"no-store"),
)
MAX_CHAT_ATTACHMENT_REQUEST_BYTES = 25 * 1024 * 1024 + 65_536


def _trusted_client_address(
    scope: dict[str, Any],
    trusted_proxy_cidrs: list[str],
) -> str:
    client = scope.get("client")
    direct_address = client[0] if client else "unknown"
    if direct_address == "unknown" or not trusted_proxy_cidrs:
        return direct_address
    try:
        direct_ip = ipaddress.ip_address(direct_address)
    except ValueError:
        return direct_address
    trusted = False
    for cidr in trusted_proxy_cidrs:
        try:
            if direct_ip in ipaddress.ip_network(cidr, strict=False):
                trusted = True
                break
        except ValueError:
            continue
    if not trusted:
        return direct_address
    forwarded_for_values = [
        value.decode("latin-1")
        for key, value in scope.get("headers", [])
        if key.lower() == b"x-forwarded-for"
    ]
    if not forwarded_for_values:
        return direct_address
    candidates = [
        candidate.strip()
        for value in forwarded_for_values
        for candidate in value.split(",")
        if candidate.strip()
    ]
    if not candidates:
        return direct_address
    try:
        candidate_ips = [ipaddress.ip_address(candidate) for candidate in candidates]
    except ValueError:
        return direct_address
    trusted_networks: list[ipaddress.IPv4Network | ipaddress.IPv6Network] = []
    for cidr in trusted_proxy_cidrs:
        try:
            trusted_networks.append(ipaddress.ip_network(cidr, strict=False))
        except ValueError:
            continue
    for candidate, candidate_ip in zip(reversed(candidates), reversed(candidate_ips), strict=True):
        if not any(candidate_ip in network for network in trusted_networks):
            return candidate
    return direct_address


def trusted_client_address(
    scope: dict[str, Any],
    trusted_proxy_cidrs: list[str],
) -> str:
    return _trusted_client_address(scope, trusted_proxy_cidrs)


class RequestTooLarge(Exception):
    pass


class ApiHardeningMiddleware:
    def __init__(
        self,
        app: Callable[..., Awaitable[None]],
        max_request_bytes: int,
        max_upload_bytes: int,
    ) -> None:
        self.app = app
        self.max_request_bytes = max_request_bytes
        self.max_upload_bytes = max_upload_bytes

    async def __call__(self, scope: dict[str, Any], receive: ASGIReceive, send: ASGISend) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        response_started = False
        request_id = uuid.uuid4().hex
        scope.setdefault("state", {})["request_id"] = request_id

        async def send_with_security_headers(message: ASGIMessage) -> None:
            nonlocal response_started
            if message["type"] == "http.response.start":
                response_started = True
                headers = list(message.get("headers", []))
                existing = {key.lower() for key, _ in headers}
                headers.extend((key, value) for key, value in _SECURITY_HEADERS if key not in existing)
                if b"x-request-id" not in existing:
                    headers.append((b"x-request-id", request_id.encode("ascii")))
                if scope["app"].state.settings.session_cookie_secure and b"strict-transport-security" not in existing:
                    headers.append((b"strict-transport-security", b"max-age=31536000"))
                message["headers"] = headers
            await send(message)

        if scope.get("method") == "POST" and scope.get("path") == "/chat/attachments":
            route_max_bytes = MAX_CHAT_ATTACHMENT_REQUEST_BYTES
        elif scope.get("method") == "POST" and scope.get("path") == "/media/videos":
            route_max_bytes = scope["app"].state.settings.video_upload_max_bytes + 65_536
        elif scope.get("method") == "POST" and scope.get("path") == "/statuses":
            settings = scope["app"].state.settings
            route_max_bytes = max(
                settings.media_upload_max_bytes,
                settings.video_upload_max_bytes,
            ) + 65_536
        elif scope.get("method") == "POST" and scope.get("path") in {"/media/photos", "/media/documents"}:
            route_max_bytes = self.max_upload_bytes
        else:
            route_max_bytes = self.max_request_bytes
        content_length = next(
            (value for key, value in scope.get("headers", []) if key.lower() == b"content-length"),
            None,
        )
        if content_length is not None:
            try:
                declared_length = int(content_length)
            except ValueError:
                declared_length = route_max_bytes + 1
            if declared_length < 0 or declared_length > route_max_bytes:
                await self._send_error(send_with_security_headers, 413, "REQUEST_TOO_LARGE", "Request body is too large.")
                return

        received_bytes = 0

        async def receive_with_limit() -> ASGIMessage:
            nonlocal received_bytes
            message = await receive()
            if message["type"] == "http.request":
                received_bytes += len(message.get("body", b""))
                if received_bytes > route_max_bytes:
                    raise RequestTooLarge
            return message

        try:
            await self.app(scope, receive_with_limit, send_with_security_headers)
        except RequestTooLarge:
            if not response_started:
                await self._send_error(
                    send_with_security_headers,
                    413,
                    "REQUEST_TOO_LARGE",
                    "Request body is too large.",
                )

    @staticmethod
    async def _send_error(
        send: ASGISend,
        status_code: int,
        code: str,
        message: str,
    ) -> None:
        body = json.dumps({"error": {"code": code, "message": message}}).encode()
        await send(
            {
                "type": "http.response.start",
                "status": status_code,
                "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())],
            }
        )
        await send({"type": "http.response.body", "body": body})


class RedisRateLimitMiddleware:
    def __init__(self, app: Callable[..., Awaitable[None]]) -> None:
        self.app = app

    async def __call__(self, scope: dict[str, Any], receive: ASGIReceive, send: ASGISend) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        settings = scope["app"].state.settings
        if not settings.rate_limiting_enabled:
            await self.app(scope, receive, send)
            return

        route = (scope.get("method", ""), scope.get("path", ""))
        limits = SENSITIVE_ROUTE_LIMITS.get(route)
        route_key = route[1]
        if limits is None and route[0] == "POST" and route[1].startswith("/live-streams/") and route[1].endswith("/token"):
            limits = (30, 60 * 60)
            route_key = "/live-streams/{stream_id}/token"
        if limits is None and route[0] == "POST" and route[1].startswith("/media/direct-uploads/") and route[1].endswith("/complete"):
            limits = (40, 60 * 60)
            route_key = "/media/direct-uploads/{media_id}/complete"
        if limits is None and route[1].startswith("/calls/"):
            call_action = route[1].rsplit("/", 1)[-1]
            if route[0] == "POST" and call_action in {
                "accept", "decline", "connected", "heartbeat", "token"
            }:
                limits = (600 if call_action == "heartbeat" else 30, 60 * 60)
                route_key = f"/calls/{{call_id}}/{call_action}"
            elif route[0] == "DELETE" and len(route[1].split("/")) == 3:
                limits = (30, 60 * 60)
                route_key = "/calls/{call_id}"
        if limits is None and route[1].startswith("/live-streams/"):
            action = route[1].rsplit("/", 1)[-1]
            if route[0] == "POST" and action == "messages":
                limits = (120, 60 * 60)
                route_key = "/live-streams/{stream_id}/messages"
            elif route[0] == "POST" and action == "join-requests":
                limits = (20, 60 * 60)
                route_key = "/live-streams/{stream_id}/join-requests"
            elif route[0] == "POST" and action == "heartbeat":
                limits = (600, 60 * 60)
                route_key = "/live-streams/{stream_id}/heartbeat"
            elif route[0] == "PATCH" and len(route[1].split("/")) == 5:
                limits = (60, 60 * 60)
                route_key = "/live-streams/{stream_id}/join-requests/{request_id}"
        if (
            limits is None
            and route[0] == "POST"
            and route[1].startswith("/chat/meetup-payments/")
            and route[1].endswith("/arrival-check-ins")
        ):
            limits = (5, 60 * 60)
            route_key = "/chat/meetup-payments/{payment_id}/arrival-check-ins"
        if limits is None and route[0] == "POST" and route[1].startswith("/chat/meetup-payments/"):
            limits = (20, 60 * 60)
            route_key = "/chat/meetup-payments/{payment_id}"
        if limits is None and route[0] == "POST" and route[1].startswith("/chat/threads/") and route[1].endswith("/messages"):
            limits = (180, 60)
            route_key = "/chat/threads/{thread_id}/messages"
        if limits is None:
            await self.app(scope, receive, send)
            return

        redis_client = scope["app"].state.rate_limit_redis
        if redis_client is None:
            await self._send_error(send, 503, "SERVICE_UNAVAILABLE", "Security controls are unavailable.")
            return

        limit, window_seconds = limits
        remote_address = trusted_client_address(
            scope,
            settings.trusted_proxy_cidrs,
        )
        address_digest = hashlib.sha256(remote_address.encode("utf-8")).hexdigest()
        key = f"flingra:rate-limit:v1:{route_key}:{address_digest}"
        try:
            allowed = await redis_client.eval(_FIXED_WINDOW_SCRIPT, 1, key, limit, window_seconds)
        except RedisError:
            logger.error("Rate-limit storage is unavailable; refusing sensitive request.")
            await self._send_error(send, 503, "SERVICE_UNAVAILABLE", "Security controls are unavailable.")
            return

        if not allowed:
            request_id = scope.get("state", {}).get("request_id", "unknown")
            logger.warning(
                "Sensitive request rate limited: path=%s request_id=%s",
                route[1],
                request_id,
            )
            await self._send_error(send, 429, "RATE_LIMITED", "Too many requests. Try again later.")
            return

        await self.app(scope, receive, send)

    @staticmethod
    async def _send_error(send: ASGISend, status_code: int, code: str, message: str) -> None:
        body = json.dumps({"error": {"code": code, "message": message}}).encode()
        await send(
            {
                "type": "http.response.start",
                "status": status_code,
                "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())],
            }
        )
        await send({"type": "http.response.body", "body": body})
