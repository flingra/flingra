import hashlib
import hmac
import logging
from urllib.parse import quote, urlparse

import httpx

from app.config import Settings
from app.errors import ServiceUnavailable

logger = logging.getLogger("uvicorn.error")
_ALLOWED_FILE_HOSTS = {"files.dojah.io", "images.dojah.io"}
_ALLOWED_IMAGE_TYPES = {"application/octet-stream", "image/jpeg", "image/png", "image/webp"}


class DojahClient:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings

    @property
    def configured(self) -> bool:
        return bool(
            self.settings.dojah_app_id
            and self.settings.dojah_secret_key
            and self.settings.dojah_webhook_secret
            and self.settings.cloudinary_cloud_name
            and self.settings.cloudinary_api_key
            and self.settings.cloudinary_api_secret
        )

    def initiate(self, document_type: str, verification_id: str) -> tuple[str, str, str]:
        if not self.configured:
            raise ServiceUnavailable("Dojah verification is not configured.")
        base_url = (
            "https://sandbox.dojah.io"
            if self.settings.dojah_environment == "sandbox"
            else "https://api.dojah.io"
        )
        local_reference = f"flingra-{verification_id}"
        try:
            response = httpx.post(
                f"{base_url}/api/v1/kyc/verification/initiate",
                headers={
                    "AppId": self.settings.dojah_app_id or "",
                    "Authorization": self.settings.dojah_secret_key.get_secret_value(),
                    "Content-Type": "application/json",
                },
                json={
                    "type": f"{document_type.lower()}_with_selfie",
                    "reference_id": local_reference,
                    "metadata": {"flingraVerificationId": verification_id},
                },
                timeout=20.0,
                follow_redirects=False,
            )
            response.raise_for_status()
            payload = response.json()
        except (httpx.HTTPError, ValueError) as exc:
            status_code = (
                exc.response.status_code
                if isinstance(exc, httpx.HTTPStatusError)
                else None
            )
            logger.warning("Dojah session initiation failed; upstream_status=%s", status_code)
            raise ServiceUnavailable(
                "Identity verification is temporarily unavailable."
            ) from exc

        entity = payload.get("entity") if isinstance(payload, dict) else None
        ucode = entity.get("ucode") if isinstance(entity, dict) else None
        provider_reference = entity.get("reference_id") if isinstance(entity, dict) else None
        if not isinstance(ucode, str) or not ucode or not isinstance(provider_reference, str):
            logger.warning("Dojah session initiation returned an invalid response.")
            raise ServiceUnavailable("Identity verification is temporarily unavailable.")
        verification_url = f"https://identity.dojah.io/verify/{quote(ucode, safe='')}"
        return provider_reference, ucode, verification_url

    def verify_webhook_signature(self, body: bytes, signature: str | None) -> bool:
        secret = self.settings.dojah_webhook_secret
        if secret is None or signature is None or len(signature) != 64:
            return False
        expected = hmac.new(
            secret.get_secret_value().encode("utf-8"),
            body,
            hashlib.sha256,
        ).hexdigest()
        return hmac.compare_digest(expected, signature.lower())

    async def download_image(self, url: str, max_bytes: int) -> tuple[bytes, str]:
        try:
            parsed = urlparse(url)
            port = parsed.port
        except ValueError as exc:
            raise ServiceUnavailable("Dojah supplied an invalid verification file URL.") from exc
        if (
            parsed.scheme != "https"
            or parsed.hostname not in _ALLOWED_FILE_HOSTS
            or port not in (None, 443)
            or parsed.username is not None
            or parsed.password is not None
        ):
            raise ServiceUnavailable("Dojah supplied an invalid verification file URL.")

        try:
            async with httpx.AsyncClient(
                timeout=20.0,
                follow_redirects=False,
            ) as client:
                async with client.stream("GET", url) as response:
                    response.raise_for_status()
                    content_type = response.headers.get("content-type", "").split(";", 1)[0].lower()
                    if content_type not in _ALLOWED_IMAGE_TYPES:
                        raise ServiceUnavailable(
                            "Dojah supplied an unsupported verification file."
                        )
                    body = bytearray()
                    async for chunk in response.aiter_bytes():
                        body.extend(chunk)
                        if len(body) > max_bytes:
                            raise ServiceUnavailable(
                                "Dojah supplied a verification file that is too large."
                            )
        except ServiceUnavailable:
            raise
        except httpx.HTTPError as exc:
            logger.warning("Dojah verification file download failed.")
            raise ServiceUnavailable(
                "Identity verification files are temporarily unavailable."
            ) from exc
        return bytes(body), content_type
