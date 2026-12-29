import base64
import hashlib
import hmac
import re
import secrets
import struct
import time
import zlib

from app.config import Settings
from app.errors import ServiceUnavailable

TOKEN_TTL_SECONDS = 3600
MAX_TOKEN_TTL_SECONDS = 24 * 60 * 60
_APP_CREDENTIAL_PATTERN = re.compile(r"^[0-9a-fA-F]{32}$")


def _pack_uint16(value: int) -> bytes:
    return struct.pack("<H", value)


def _pack_uint32(value: int) -> bytes:
    return struct.pack("<I", value)


def _pack_string(value: str | bytes) -> bytes:
    encoded = value.encode("utf-8") if isinstance(value, str) else value
    return _pack_uint16(len(encoded)) + encoded


def create_rtc_token(
    settings: Settings,
    *,
    channel_name: str,
    identity: str,
    can_publish: bool,
    ttl_seconds: int = TOKEN_TTL_SECONDS,
) -> tuple[str, str]:
    app_id = settings.agora_app_id
    certificate = settings.agora_app_certificate.get_secret_value() if settings.agora_app_certificate else None
    if not app_id or not certificate:
        raise ServiceUnavailable("Agora RTC is not configured.")
    if not _APP_CREDENTIAL_PATTERN.fullmatch(app_id) or not _APP_CREDENTIAL_PATTERN.fullmatch(certificate):
        raise ServiceUnavailable("Agora App ID and certificate must each be 32 hexadecimal characters.")
    if not channel_name or len(channel_name.encode("utf-8")) >= 64:
        raise ServiceUnavailable("Agora channel names must be between 1 and 63 bytes.")
    if not identity or len(identity.encode("utf-8")) > 255:
        raise ServiceUnavailable("Agora user identities must be between 1 and 255 bytes.")
    if not 1 <= ttl_seconds <= MAX_TOKEN_TTL_SECONDS:
        raise ValueError(f"Agora RTC tokens must expire within {MAX_TOKEN_TTL_SECONDS} seconds.")

    issued_at = int(time.time())
    salt = secrets.randbelow(99_999_999) + 1
    privileges = {1: ttl_seconds}
    if can_publish:
        privileges.update({2: ttl_seconds, 3: ttl_seconds})

    service = (
        _pack_uint16(1)
        + _pack_uint16(len(privileges))
        + b"".join(_pack_uint16(key) + _pack_uint32(value) for key, value in sorted(privileges.items()))
        + _pack_string(channel_name)
        + _pack_string(identity)
    )
    signing_info = (
        _pack_string(app_id)
        + _pack_uint32(issued_at)
        + _pack_uint32(ttl_seconds)
        + _pack_uint32(salt)
        + _pack_uint16(1)
        + service
    )
    signing_key = hmac.new(_pack_uint32(issued_at), certificate.encode("utf-8"), hashlib.sha256).digest()
    signing_key = hmac.new(_pack_uint32(salt), signing_key, hashlib.sha256).digest()
    signature = hmac.new(signing_key, signing_info, hashlib.sha256).digest()
    token = "007" + base64.b64encode(zlib.compress(_pack_string(signature) + signing_info)).decode("ascii")
    return app_id, token
