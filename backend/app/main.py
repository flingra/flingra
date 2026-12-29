import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy.exc import SQLAlchemyError, TimeoutError as SQLAlchemyTimeoutError

from app.config import Settings, get_settings
from app.database import check_database, get_engine
from app.errors import ApiException, ServiceUnavailable
from app.migrate import run_configured_migrations
from app.middleware import ApiHardeningMiddleware, RedisRateLimitMiddleware
from app.monitoring import MonitoredActionAuditMiddleware
from app.routes.auth import router as auth_router
from app.routes.admin import router as admin_router
from app.routes.media import router as media_router, status_router
from app.routes.profiles import discovery_router, router as profiles_router
from app.routes.location import (
    create_location_http_client,
    install_log_redaction,
    router as location_router,
)
from app.routes.safety import router as safety_router
from app.routes.chat import router as chat_router
from app.routes.settings import router as settings_router
from app.routes.admin_safety import router as admin_safety_router
from app.routes.admin_operations import router as admin_operations_router
from app.routes.content import router as content_router
from app.routes.profile_extras import router as profile_extras_router
from app.routes.subscriptions import router as subscriptions_router
from app.routes.commerce import router as commerce_router
from app.routes.payouts import router as payouts_router
from app.routes.meetup_admin import router as meetup_admin_router
from app.routes.referrals import router as referrals_router
from app.routes.livestreams import router as livestreams_router
from app.realtime import (
    publish_realtime_notifications,
    router as realtime_router,
)
from app.routes.calls import router as calls_router
from app.routes.videos import router as videos_router
from app.routes.identity_verification import router as identity_verification_router

logger = logging.getLogger("uvicorn.error")


def create_app(settings: Settings | None = None) -> FastAPI:
    app_settings = settings or get_settings()
    if app_settings.require_origin_allowlist and not app_settings.allowed_origins:
        raise ValueError(
            "FLINGRA_REQUIRE_ORIGIN_ALLOWLIST requires FLINGRA_ALLOWED_ORIGINS."
        )

    def apply_pending_migrations() -> list[str]:
        if get_engine(app_settings).dialect.name == "mysql":
            return run_configured_migrations(app_settings)
        return []

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        redis_client = app.state.rate_limit_redis
        app.state.realtime_event_loop = asyncio.get_running_loop()
        try:
            install_log_redaction()
            app.state.database_schema_ready = None
            try:
                check_database(app_settings)
            except ServiceUnavailable as exc:
                logger.error("Database connection check failed: %s", exc.message)
            else:
                logger.info("Database connection check succeeded.")
                try:
                    applied = apply_pending_migrations()
                except (OSError, RuntimeError, SQLAlchemyError):
                    app.state.database_schema_ready = False
                    logger.exception("Database schema migration failed.")
                else:
                    app.state.database_schema_ready = True
                    if applied:
                        logger.info("Applied %d database migration(s).", len(applied))
                    elif get_engine(app_settings).dialect.name == "mysql":
                        logger.info("Database schema is up to date.")

            if app_settings.rate_limiting_enabled and redis_client is None:
                logger.error(
                    "Rate-limit storage is not configured; sensitive routes will fail closed."
                )
            if redis_client is not None:
                try:
                    await redis_client.ping()
                except RedisError:
                    logger.error("Redis is unavailable; realtime push and Redis-backed limits may fail.")
                else:
                    logger.info("Redis connection succeeded.")

            async with create_location_http_client() as location_http_client:
                app.state.location_http_client = location_http_client
                try:
                    yield
                finally:
                    app.state.location_http_client = None
        finally:
            app.state.realtime_event_loop = None
            if redis_client is not None:
                await redis_client.aclose()

    docs_enabled = not app_settings.require_origin_allowlist
    application = FastAPI(
        title="Flingra API",
        version="0.1.0",
        lifespan=lifespan,
        docs_url="/docs" if docs_enabled else None,
        redoc_url="/redoc" if docs_enabled else None,
        openapi_url="/openapi.json" if docs_enabled else None,
    )
    application.state.settings = app_settings
    application.state.media_storage = None
    application.state.location_http_client = None
    application.state.rate_limit_redis = (
        Redis.from_url(
            app_settings.rate_limit_redis_url.get_secret_value(),
            socket_connect_timeout=1,
            socket_timeout=1,
            health_check_interval=30,
        )
        if app_settings.rate_limit_redis_url
        else None
    )

    def publish_realtime(recipient_ids: tuple[str, ...]) -> None:
        redis_client = application.state.rate_limit_redis
        event_loop = getattr(application.state, "realtime_event_loop", None)
        if redis_client is None or event_loop is None or event_loop.is_closed():
            return
        try:
            asyncio.run_coroutine_threadsafe(
                publish_realtime_notifications(redis_client, recipient_ids),
                event_loop,
            )
        except RuntimeError:
            logger.exception("Realtime event notification could not be scheduled.")

    application.state.realtime_publisher = publish_realtime
    application.add_middleware(RedisRateLimitMiddleware)
    application.add_middleware(
        ApiHardeningMiddleware,
        max_request_bytes=app_settings.max_request_bytes,
        max_upload_bytes=app_settings.media_upload_max_bytes + 65_536,
    )
    application.add_middleware(MonitoredActionAuditMiddleware, settings=app_settings)
    application.include_router(auth_router)
    application.include_router(admin_router)
    application.include_router(admin_safety_router)
    application.include_router(admin_operations_router)
    application.include_router(profiles_router)
    application.include_router(discovery_router)
    application.include_router(location_router)
    application.include_router(media_router)
    application.include_router(status_router)
    application.include_router(content_router)
    application.include_router(profile_extras_router)
    application.include_router(subscriptions_router)
    application.include_router(commerce_router)
    application.include_router(payouts_router)
    application.include_router(meetup_admin_router)
    application.include_router(referrals_router)
    application.include_router(livestreams_router)
    application.include_router(calls_router)
    application.include_router(videos_router)
    application.include_router(realtime_router)
    application.include_router(safety_router)
    application.include_router(chat_router)
    application.include_router(settings_router)
    application.include_router(identity_verification_router)

    if app_settings.allowed_origins:
        if "*" in app_settings.allowed_origins:
            raise ValueError("FLINGRA_ALLOWED_ORIGINS must not contain '*'.")
        application.add_middleware(
            CORSMiddleware,
            allow_origins=app_settings.allowed_origins,
            allow_credentials=True,
            allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
            allow_headers=["Content-Type", "X-CSRF-Token", "Idempotency-Key"],
            expose_headers=["X-CSRF-Token"],
        )

    @application.exception_handler(ApiException)
    async def api_exception_handler(_: Request, exc: ApiException) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            content={"error": {"code": exc.code, "message": exc.message}},
        )

    @application.exception_handler(RequestValidationError)
    async def validation_exception_handler(_: Request, exc: RequestValidationError) -> JSONResponse:
        details = "; ".join(
            f"{'.'.join(str(part) for part in error['loc'] if part != 'body')}: {error['msg']}"
            for error in exc.errors()
        )
        return JSONResponse(
            status_code=422,
            content={
                "error": {
                    "code": "INVALID_REQUEST",
                    "message": details or "The request is invalid.",
                }
            },
        )

    @application.exception_handler(SQLAlchemyTimeoutError)
    async def database_pool_timeout_handler(
        _: Request, exc: SQLAlchemyTimeoutError
    ) -> JSONResponse:
        logger.warning("Database connection pool is exhausted: %s", exc)
        return JSONResponse(
            status_code=503,
            headers={"Retry-After": "1"},
            content={
                "error": {
                    "code": "SERVICE_UNAVAILABLE",
                    "message": "The database is busy. Please retry shortly.",
                }
            },
        )

    @application.get("/health/live", tags=["health"])
    def live() -> dict[str, str]:
        return {"status": "ok"}

    @application.get("/", tags=["health"])
    def status() -> dict[str, str]:
        return {"status": "ok"}

    @application.get("/health/ready", tags=["health"])
    async def ready() -> dict[str, str]:
        check_database(app_settings)
        if application.state.database_schema_ready is None:
            try:
                applied = apply_pending_migrations()
            except (OSError, RuntimeError, SQLAlchemyError) as exc:
                application.state.database_schema_ready = False
                logger.exception("Database schema migration failed.")
                raise ServiceUnavailable("Database schema is not ready.") from exc
            else:
                application.state.database_schema_ready = True
                if applied:
                    logger.info("Applied %d database migration(s).", len(applied))
        if not application.state.database_schema_ready:
            raise ServiceUnavailable("Database schema is not ready.")
        if app_settings.rate_limiting_enabled:
            redis_client = application.state.rate_limit_redis
            if redis_client is None:
                raise ServiceUnavailable("Rate-limit storage is not configured.")
            try:
                await redis_client.ping()
            except RedisError as exc:
                raise ServiceUnavailable("Rate-limit storage is unavailable.") from exc
        return {"status": "ready and running"}

    return application


app = create_app()