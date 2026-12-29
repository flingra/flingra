import base64
import hashlib
import secrets
import time

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerifyMismatchError
from cryptography.fernet import Fernet, InvalidToken
import pyotp

from app.config import Settings

password_hasher = PasswordHasher()
_TOTP_ENC_PREFIX = "enc:v1:"


def hash_password(password: str) -> str:
    return password_hasher.hash(password)


def verify_password(password_hash: str, password: str) -> bool:
    try:
        return password_hasher.verify(password_hash, password)
    except (InvalidHashError, VerifyMismatchError):
        return False


def generate_token() -> str:
    return secrets.token_urlsafe(32)


def generate_verification_code() -> str:
    return f"{secrets.randbelow(1_000_000):06d}"


def hash_token(token: str) -> bytes:
    return hashlib.sha256(token.encode("utf-8")).digest()


def _totp_fernet(settings: Settings) -> Fernet | None:
    if settings.totp_encryption_key is None:
        return None
    raw = settings.totp_encryption_key.get_secret_value().strip()
    if not raw:
        return None
    digest = hashlib.sha256(raw.encode("utf-8")).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def encrypt_totp_secret(secret: str, settings: Settings) -> str:
    fernet = _totp_fernet(settings)
    if fernet is None:
        return secret
    return _TOTP_ENC_PREFIX + fernet.encrypt(secret.encode("utf-8")).decode("ascii")


def decrypt_totp_secret(stored: str | None, settings: Settings) -> str | None:
    if not stored:
        return None
    if not stored.startswith(_TOTP_ENC_PREFIX):
        return stored
    fernet = _totp_fernet(settings)
    if fernet is None:
        return None
    token = stored[len(_TOTP_ENC_PREFIX):].encode("ascii")
    try:
        return fernet.decrypt(token).decode("utf-8")
    except InvalidToken:
        return None


def verify_totp_with_replay_check(
    secret: str | None,
    code: str,
    last_used_step: int | None,
    *,
    valid_window: int = 1,
) -> int | None:
    if not secret or not code or len(code) != 6 or not code.isdigit():
        return None
    totp = pyotp.TOTP(secret)
    now_ts = int(time.time())
    current_step = now_ts // totp.interval
    for offset in range(-valid_window, valid_window + 1):
        step = current_step + offset
        if step < 0:
            continue
        if totp.verify(code, for_time=step * totp.interval, valid_window=0):
            if last_used_step is not None and step <= int(last_used_step):
                return None
            return step
    return None


def mask_contact(identifier: str, identifier_type: str) -> str:
    if identifier_type == "email":
        local, domain = identifier.split("@", maxsplit=1)
        return f"{local[:1]}•••@{domain}"
    if len(identifier) <= 4:
        return "••••"
    return f"{identifier[:2]}••••{identifier[-2:]}"
