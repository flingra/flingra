import asyncio
from collections import defaultdict
from threading import get_ident

from fastapi.testclient import TestClient
from starlette.requests import Request

from app.config import Settings
from app.errors import ApiException
from app.main import create_app
from app.middleware import _trusted_client_address
from app.monitoring import MonitoredActionAuditMiddleware
from app.routes.admin import _check_admin_origin


class FakeRedis:
    def __init__(self) -> None:
        self.counts: defaultdict[str, int] = defaultdict(int)

    async def ping(self) -> bool:
        return True

    async def eval(self, _script: str, _key_count: int, key: str, limit: int, _window: int) -> int:
        self.counts[key] += 1
        return int(self.counts[key] <= int(limit))

    async def aclose(self) -> None:
        return None


def test_monitored_action_audit_runs_database_work_off_event_loop(monkeypatch) -> None:
    event_loop_thread: list[int] = []
    audit_thread: list[int] = []

    async def app(scope, _receive, send) -> None:
        event_loop_thread.append(get_ident())
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b""})

    middleware = MonitoredActionAuditMiddleware(
        app,
        Settings(_env_file=None, database_url="sqlite://"),
    )
    monkeypatch.setattr(
        middleware,
        "_record_action",
        lambda *_args: audit_thread.append(get_ident()),
    )

    async def invoke() -> None:
        async def receive():
            return {"type": "http.request", "body": b"", "more_body": False}

        async def send(_message) -> None:
            return None

        await middleware(
            {"type": "http", "method": "GET", "path": "/"},
            receive,
            send,
        )

    asyncio.run(invoke())

    assert audit_thread
    assert audit_thread[0] != event_loop_thread[0]


def test_sensitive_routes_are_rate_limited_before_body_validation(monkeypatch) -> None:
    redis_client = FakeRedis()
    monkeypatch.setattr("app.main.Redis.from_url", lambda *_args, **_kwargs: redis_client)
    application = create_app(
        Settings(
            database_url="sqlite://",
            rate_limit_redis_url="redis://localhost",
        )
    )

    with TestClient(application) as client:
        responses = [client.post("/auth/signup", json={}) for _ in range(11)]

    assert [response.status_code for response in responses[:10]] == [422] * 10
    assert responses[10].status_code == 429
    assert responses[10].json()["error"]["code"] == "RATE_LIMITED"
    assert responses[10].headers["x-content-type-options"] == "nosniff"


def test_admin_login_has_a_separate_strict_rate_limit(monkeypatch) -> None:
    redis_client = FakeRedis()
    monkeypatch.setattr("app.main.Redis.from_url", lambda *_args, **_kwargs: redis_client)
    application = create_app(
        Settings(
            database_url="sqlite://",
            rate_limit_redis_url="redis://localhost",
        )
    )

    with TestClient(application) as client:
        responses = [client.post("/admin/auth/login", json={}) for _ in range(6)]

    assert [response.status_code for response in responses[:5]] == [422] * 5
    assert responses[5].status_code == 429
    assert responses[5].json()["error"]["code"] == "RATE_LIMITED"


def test_direct_upload_finalization_is_rate_limited(monkeypatch) -> None:
    redis_client = FakeRedis()
    seen_keys: list[str] = []

    async def deny_rate_limit(
        _script: str,
        _key_count: int,
        key: str,
        _limit: int,
        _window: int,
    ) -> int:
        seen_keys.append(key)
        return 0

    redis_client.eval = deny_rate_limit
    monkeypatch.setattr("app.main.Redis.from_url", lambda *_args, **_kwargs: redis_client)
    application = create_app(
        Settings(
            database_url="sqlite://",
            rate_limit_redis_url="redis://localhost",
        )
    )

    with TestClient(application) as client:
        response = client.post(f"/media/direct-uploads/{'a' * 32}/complete")

    assert response.status_code == 429
    assert response.json()["error"]["code"] == "RATE_LIMITED"
    assert seen_keys and "/media/direct-uploads/{media_id}/complete" in seen_keys[0]


def test_meetup_arrival_check_ins_keep_safety_rate_limit(monkeypatch) -> None:
    redis_client = FakeRedis()
    seen_keys: list[str] = []

    async def deny_rate_limit(
        _script: str,
        _key_count: int,
        key: str,
        _limit: int,
        _window: int,
    ) -> int:
        seen_keys.append(key)
        return 0

    redis_client.eval = deny_rate_limit
    monkeypatch.setattr("app.main.Redis.from_url", lambda *_args, **_kwargs: redis_client)
    application = create_app(
        Settings(
            database_url="sqlite://",
            rate_limit_redis_url="redis://localhost",
        )
    )

    with TestClient(application) as client:
        response = client.post(f"/chat/meetup-payments/{'a' * 32}/arrival-check-ins")

    assert response.status_code == 429
    assert response.json()["error"]["code"] == "RATE_LIMITED"
    assert seen_keys and "/chat/meetup-payments/{payment_id}/arrival-check-ins" in seen_keys[0]


def test_sensitive_routes_fail_closed_without_redis() -> None:
    client = TestClient(
        create_app(
            Settings(
                database_url="sqlite://",
                rate_limit_redis_url=None,
            )
        )
    )

    response = client.post(
        "/auth/login",
        json={"identifier": "person@example.com", "password": "password123"},
    )

    assert response.status_code == 503
    assert response.json()["error"]["code"] == "SERVICE_UNAVAILABLE"


def test_api_responses_have_security_headers() -> None:
    client = TestClient(
        create_app(Settings(database_url="sqlite://", rate_limiting_enabled=False))
    )

    response = client.get("/health/live")

    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["x-frame-options"] == "DENY"
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["referrer-policy"] == "no-referrer"


def test_cors_preflight_allows_location_sharing_put() -> None:
    client = TestClient(
        create_app(
            Settings(
                database_url="sqlite://",
                rate_limiting_enabled=False,
                allowed_origins=["https://dev.flingra.com"],
            )
        )
    )

    response = client.options(
        "/profiles/me/location-sharing",
        headers={
            "Origin": "https://dev.flingra.com",
            "Access-Control-Request-Method": "PUT",
            "Access-Control-Request-Headers": "content-type,x-csrf-token",
        },
    )

    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == "https://dev.flingra.com"
    assert "PUT" in response.headers["access-control-allow-methods"]


def test_oversized_request_body_is_rejected() -> None:
    client = TestClient(
        create_app(
            Settings(
                database_url="sqlite://",
                rate_limiting_enabled=False,
                max_request_bytes=32,
            )
        )
    )

    response = client.post("/auth/signup", content=b'{"payload":"' + b"x" * 64 + b'"}')

    assert response.status_code == 413
    assert response.json()["error"]["code"] == "REQUEST_TOO_LARGE"
    assert response.headers["x-content-type-options"] == "nosniff"


def test_explicit_origin_allowlist_is_required_at_startup() -> None:
    import pytest

    with pytest.raises(ValueError, match="requires FLINGRA_ALLOWED_ORIGINS"):
        create_app(
            Settings(
                database_url="sqlite://",
                rate_limiting_enabled=False,
                require_origin_allowlist=True,
                allowed_origins=[],
            )
        )


def test_admin_login_rejects_disallowed_origin_when_enforced() -> None:
    import pytest

    request = Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/admin/auth/login",
            "headers": [(b"origin", b"https://attacker.example")],
        }
    )
    with pytest.raises(ApiException) as exc_info:
        _check_admin_origin(
            request,
            Settings(
                database_url="sqlite://",
                require_origin_allowlist=True,
                allowed_origins=["https://app.example.test"],
            ),
        )
    assert exc_info.value.code == "CSRF_FAILED"


def test_trusted_proxy_forwarded_address_is_used_for_rate_limits(monkeypatch) -> None:
    scope = {
        "client": ("127.0.0.1", 12345),
        "headers": [(b"x-forwarded-for", b"203.0.113.10")],
    }
    address = _trusted_client_address(scope, ["127.0.0.0/8"])
    assert address == "203.0.113.10"

    chained = _trusted_client_address(
        {
            "client": ("127.0.0.1", 12345),
            "headers": [(b"x-forwarded-for", b"198.51.100.44, 127.0.0.1")],
        },
        ["127.0.0.0/8"],
    )
    assert chained == "198.51.100.44"

    untrusted = _trusted_client_address(
        {
            "client": ("198.51.100.20", 12345),
            "headers": [(b"x-forwarded-for", b"203.0.113.10")],
        },
        ["127.0.0.0/8"],
    )
    assert untrusted == "198.51.100.20"
