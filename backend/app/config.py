from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_ENV_FILE = Path(__file__).resolve().parents[1] / ".env"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="FLINGRA_",
        env_file=BACKEND_ENV_FILE,
        env_file_encoding="utf-8",
        env_ignore_empty=True,
        extra="ignore",
    )

    database_url: str = ""
    migration_database_url: str | None = None
    db_host: str | None = None
    db_port: int = 3306
    db_name: str | None = None
    db_user: str | None = None
    db_password: SecretStr | None = None
    db_ssl_mode: str = "REQUIRED"
    db_ssl_ca: Path | None = None
    db_pool_size: int = Field(default=5, ge=1, le=50)
    db_max_overflow: int = Field(default=5, ge=0, le=50)
    db_pool_timeout: float = Field(default=30.0, gt=0, le=300)
    session_cookie_name: str = "flingra_session"
    session_ttl_hours: int = 720
    admin_session_ttl_hours: int = Field(default=8, ge=1, le=24)
    session_cookie_secure: bool = True
    totp_encryption_key: SecretStr | None = None
    allowed_origins: list[str] = Field(default_factory=list)
    admin_allowed_origins: list[str] = Field(default_factory=list)
    trusted_proxy_cidrs: list[str] = Field(default_factory=list)
    require_origin_allowlist: bool = False
    rate_limit_redis_url: SecretStr | None = None
    rate_limiting_enabled: bool = True
    demo_profiles_enabled: bool = False
    max_request_bytes: int = Field(default=1_048_576, ge=1)
    google_client_id: str | None = None
    mapbox_geocoding_token: SecretStr | None = None
    opencage_api_key: SecretStr | None = None
    nominatim_user_agent: str | None = None
    dojah_environment: Literal["sandbox", "production"] = "sandbox"
    dojah_app_id: str | None = None
    dojah_secret_key: SecretStr | None = None
    dojah_webhook_secret: SecretStr | None = None
    payment_provider: str | None = None
    paystack_secret_key: SecretStr | None = None
    termii_api_key: SecretStr | None = None
    termii_sender_id: str | None = None
    agora_app_id: str | None = None
    agora_app_certificate: SecretStr | None = None
    cloudinary_cloud_name: str | None = None
    cloudinary_api_key: str | None = None
    cloudinary_api_secret: SecretStr | None = None
    cloudinary_video_upload_preset: str | None = None
    media_upload_max_bytes: int = Field(default=10_485_760, ge=1)
    video_upload_max_bytes: int = Field(default=52_428_800, ge=1)
    brevo_api_key: SecretStr | None = None
    brevo_sender_email: str | None = None
    brevo_sender_name: str = "Flingra"
    frontend_url: str = "http://localhost:5173"
    terms_version: str = "v1"
    privacy_version: str = "v1"


@lru_cache
def get_settings() -> Settings:
    return Settings()
