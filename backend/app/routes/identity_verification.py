import hashlib
import json
import logging
import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Any
from urllib.parse import quote

from fastapi import APIRouter, Depends, Header, Request
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.audit import record_audit_event
from app.config import Settings
from app.dependencies import db_session
from app.dojah import DojahClient
from app.errors import ApiException, ServiceUnavailable
from app.routes.auth import CurrentAccount, get_app_settings, require_csrf
from app.routes.media import _normalize_image
from app.schemas import (
    DojahVerificationStartRequest,
    DojahVerificationStartResponse,
    DojahVerificationStatusResponse,
)
from app.storage import ObjectStorage, get_object_storage

logger = logging.getLogger("uvicorn.error")
router = APIRouter(tags=["identity verification"])
DbSession = Annotated[Session, Depends(db_session)]
SettingsDependency = Annotated[Settings, Depends(get_app_settings)]
ACTIVE_STATUSES = ("starting", "ongoing", "pending")


def get_dojah_client(settings: SettingsDependency) -> DojahClient:
    return DojahClient(settings)


DojahClientDependency = Annotated[DojahClient, Depends(get_dojah_client)]


def _find_value(value: Any, keys: set[str]) -> Any:
    if isinstance(value, dict):
        for key, item in value.items():
            if key.lower() in keys and item not in (None, ""):
                return item
        for item in value.values():
            found = _find_value(item, keys)
            if found not in (None, ""):
                return found
    elif isinstance(value, list):
        for item in value:
            found = _find_value(item, keys)
            if found not in (None, ""):
                return found
    return None


def _parse_birth_date(value: Any) -> date | None:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if not isinstance(value, str):
        return None
    normalized = value.strip()
    for date_format in ("%Y-%m-%d", "%d-%m-%Y", "%d/%m/%Y", "%Y/%m/%d"):
        try:
            return datetime.strptime(normalized[:10], date_format).date()
        except ValueError:
            continue
    return None


def _gender(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    normalized = value.strip().lower()
    if normalized in {"m", "male", "man"}:
        return "man"
    if normalized in {"f", "female", "woman"}:
        return "woman"
    return None


def _verification_result(event: dict[str, Any], account: Any) -> tuple[str, str | None]:
    raw_provider_status = event.get("verification_status")
    data = event.get("data")
    if not isinstance(raw_provider_status, str) and isinstance(data, dict):
        raw_provider_status = data.get("verification_status")
    provider_status = raw_provider_status.strip().lower() if isinstance(raw_provider_status, str) else ""

    if provider_status in {"ongoing", "pending"}:
        return provider_status, None
    if provider_status == "abandoned":
        return "abandoned", None
    if provider_status == "failed":
        return "rejected", "provider_failed"
    if provider_status != "completed":
        return "pending", "unsupported_provider_status"

    government = data.get("government_data") if isinstance(data, dict) else None
    selfie = data.get("selfie") if isinstance(data, dict) else None
    if not isinstance(government, dict) or not isinstance(selfie, dict):
        return "rejected", "incomplete_result"
    if government.get("status") is not True or selfie.get("status") is not True:
        return "rejected", "check_failed"
    if selfie.get("match") is False:
        return "rejected", "selfie_mismatch"

    birth_date = _parse_birth_date(
        _find_value(government, {"birthdate", "date_of_birth", "dob"})
    )
    account_birth_date = _parse_birth_date(account["date_of_birth"])
    if birth_date is None or account_birth_date is None:
        return "rejected", "incomplete_result"
    today = datetime.now(UTC).date()
    age = today.year - birth_date.year - (
        (today.month, today.day) < (birth_date.month, birth_date.day)
    )
    if age < 21:
        return "rejected", "minimum_age_not_met"
    if birth_date != account_birth_date:
        return "rejected", "date_of_birth_mismatch"

    provider_gender = _gender(_find_value(government, {"gender", "sex"}))
    account_gender = _gender(account["gender"])
    if provider_gender is None or provider_gender != account_gender:
        return "rejected", "gender_mismatch"
    if event.get("status") is False:
        return "rejected", "check_failed"
    return "verified", None


def _file_urls(event: dict[str, Any]) -> dict[str, str]:
    data = event.get("data")
    data = data if isinstance(data, dict) else {}
    files: dict[str, str] = {}
    candidates = {
        "document": (
            event.get("id_url"),
            data.get("id_url"),
            data.get("id", {}).get("id_url") if isinstance(data.get("id"), dict) else None,
        ),
        "document_back": (
            event.get("back_url"),
            data.get("back_url"),
            data.get("id", {}).get("back_url") if isinstance(data.get("id"), dict) else None,
        ),
        "selfie": (
            event.get("selfie_url"),
            data.get("selfie_url"),
            data.get("selfie", {}).get("selfie_url")
            if isinstance(data.get("selfie"), dict)
            else None,
        ),
    }
    for name, values in candidates.items():
        url = next((value for value in values if isinstance(value, str) and value), None)
        if url is not None:
            files[name] = url
    return files


def _event_reference(event: dict[str, Any], key: str) -> str | None:
    value = event.get(key)
    if value is None and isinstance(event.get("data"), dict):
        value = event["data"].get(key)
    return value if isinstance(value, str) and value else None


def _cleanup_objects(storage: ObjectStorage, objects: list[str]) -> None:
    for object_key in objects:
        try:
            storage.delete(object_key, "image/jpeg")
        except ServiceUnavailable:
            logger.error("Failed to clean up an unreferenced Dojah identity image.")


@router.get(
    "/identity-verification/dojah/status",
    response_model=DojahVerificationStatusResponse,
)
def dojah_verification_status(
    account: CurrentAccount,
    db: DbSession,
    client: DojahClientDependency,
) -> DojahVerificationStatusResponse:
    verification = db.execute(
        text(
            """
            SELECT id AS verification_id, document_type, status, ucode, provider_status,
                   result_reason AS reason, created_at, completed_at
            FROM dojah_verifications
            WHERE account_id = :account_id
            ORDER BY created_at DESC, id DESC
            LIMIT 1
            """
        ),
        {"account_id": account.account_id},
    ).mappings().one_or_none()
    summary = dict(verification) if verification is not None else None
    if summary is not None:
        ucode = summary.pop("ucode")
        summary["verification_url"] = (
            f"https://identity.dojah.io/verify/{quote(ucode, safe='')}"
            if summary["status"] in ACTIVE_STATUSES and isinstance(ucode, str) and ucode
            else None
        )
    return DojahVerificationStatusResponse(
        configured=client.configured,
        verification=summary,
    )


@router.post(
    "/identity-verification/dojah/start",
    response_model=DojahVerificationStartResponse,
    status_code=201,
    dependencies=[Depends(require_csrf)],
)
def start_dojah_verification(
    request: Request,
    body: DojahVerificationStartRequest,
    account: CurrentAccount,
    db: DbSession,
    client: DojahClientDependency,
) -> DojahVerificationStartResponse:
    if not body.consent:
        raise ApiException(
            "CONSENT_REQUIRED",
            "Consent is required to share your identity details with Dojah.",
            400,
        )
    if not account["email_verified"]:
        raise ApiException(
            "CONTACT_NOT_VERIFIED",
            "Verify your contact before starting identity verification.",
            403,
        )
    if not client.configured:
        raise ServiceUnavailable("Dojah verification is not configured.")

    now = datetime.now(UTC).replace(tzinfo=None)
    db.execute(
        text(
            """
            UPDATE dojah_verifications
            SET status = 'abandoned', ucode = NULL, result_reason = 'session_expired',
                completed_at = :now, updated_at = :now
            WHERE account_id = :account_id
              AND status IN ('starting', 'ongoing', 'pending')
              AND created_at < :expired_before
            """
        ),
        {
            "account_id": account.account_id,
            "now": now,
            "expired_before": now - timedelta(hours=1),
        },
    )
    active = db.execute(
        text(
            """
            SELECT id
            FROM dojah_verifications
            WHERE account_id = :account_id AND status IN ('starting', 'ongoing', 'pending')
            ORDER BY created_at DESC, id DESC
            LIMIT 1
            """
        ),
        {"account_id": account.account_id},
    ).mappings().one_or_none()
    if active is not None:
        raise ApiException(
            "VERIFICATION_IN_PROGRESS",
            "An identity verification is already in progress.",
            409,
        )

    profile = db.execute(
        text(
            """
            SELECT document_verification, document_type
            FROM profiles WHERE account_id = :account_id
            """
        ),
        {"account_id": account.account_id},
    ).mappings().one_or_none()
    if profile is None:
        raise ApiException("PROFILE_NOT_FOUND", "Your profile could not be found.", 404)

    verification_id = uuid.uuid4().hex
    local_reference = f"flingra-{verification_id}"
    try:
        db.execute(
            text(
                """
                INSERT INTO dojah_verifications (
                    id, account_id, local_reference, document_type, status,
                    previous_document_status, previous_document_type,
                    consent_version, consented_at, created_at, updated_at
                )
                VALUES (
                    :id, :account_id, :local_reference, :document_type, 'starting',
                    :previous_document_status, :previous_document_type,
                    'dojah-disclosure-v1', :now, :now, :now
                )
                """
            ),
            {
                "id": verification_id,
                "account_id": account.account_id,
                "local_reference": local_reference,
                "document_type": body.document_type,
                "previous_document_status": profile["document_verification"] or "unverified",
                "previous_document_type": profile["document_type"],
                "now": now,
            },
        )
        db.commit()
    except SQLAlchemyError as exc:
        db.rollback()
        raise ServiceUnavailable("Could not start identity verification.") from exc

    try:
        provider_reference, ucode, verification_url = client.initiate(
            body.document_type,
            verification_id,
        )
    except ServiceUnavailable:
        try:
            db.execute(
                text(
                    """
                    UPDATE dojah_verifications
                    SET status = 'failed', result_reason = 'provider_unavailable',
                        completed_at = :now
                    WHERE id = :id AND status = 'starting'
                    """
                ),
                {"id": verification_id, "now": datetime.now(UTC).replace(tzinfo=None)},
            )
            record_audit_event(
                db,
                request,
                event_type="identity_verification.dojah.started",
                actor_type="user",
                actor_id=account.account_id,
                subject_account_id=account.account_id,
                outcome="failure",
                metadata={"verificationId": verification_id, "reason": "provider_unavailable"},
            )
            db.commit()
        except SQLAlchemyError as exc:
            db.rollback()
            logger.error("Failed to record an unsuccessful Dojah session start.")
            raise ServiceUnavailable("Could not start identity verification.") from exc
        raise

    try:
        db.execute(
            text(
                """
                UPDATE dojah_verifications
                SET dojah_reference = :dojah_reference, ucode = :ucode,
                    status = CASE WHEN status = 'starting' THEN 'ongoing' ELSE status END,
                    updated_at = :now
                WHERE id = :id AND status IN ('starting', 'ongoing', 'pending')
                """
            ),
            {
                "id": verification_id,
                "dojah_reference": provider_reference,
                "ucode": ucode,
                "now": datetime.now(UTC).replace(tzinfo=None),
            },
        )
        record_audit_event(
            db,
            request,
            event_type="identity_verification.dojah.started",
            actor_type="user",
            actor_id=account.account_id,
            subject_account_id=account.account_id,
            outcome="success",
            metadata={"verificationId": verification_id, "documentType": body.document_type},
        )
        db.commit()
    except SQLAlchemyError as exc:
        db.rollback()
        raise ServiceUnavailable("Could not save the identity verification session.") from exc

    current_status = db.execute(
        text("SELECT status FROM dojah_verifications WHERE id = :id"),
        {"id": verification_id},
    ).scalar_one()
    if current_status == "abandoned":
        raise ApiException(
            "VERIFICATION_SUPERSEDED",
            "This verification session was superseded. Start a new verification.",
            409,
        )
    return DojahVerificationStartResponse(
        verification_id=verification_id,
        verification_url=verification_url,
        status=current_status,
    )


@router.post("/webhooks/dojah", status_code=200)
async def receive_dojah_webhook(
    request: Request,
    db: DbSession,
    client: DojahClientDependency,
    settings: SettingsDependency,
    signature: Annotated[str | None, Header(alias="x-dojah-signature")] = None,
) -> dict[str, bool]:
    if settings.dojah_webhook_secret is None:
        raise ServiceUnavailable("Dojah webhook verification is not configured.")
    body = await request.body()
    if not client.verify_webhook_signature(body, signature):
        raise ApiException("INVALID_WEBHOOK_SIGNATURE", "Invalid webhook signature.", 401)
    try:
        event = json.loads(body)
    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise ApiException("INVALID_WEBHOOK", "The webhook payload is invalid.", 400) from exc
    if not isinstance(event, dict):
        raise ApiException("INVALID_WEBHOOK", "The webhook payload is invalid.", 400)

    metadata = event.get("metadata")
    if not isinstance(metadata, dict) and isinstance(event.get("data"), dict):
        metadata = event["data"].get("metadata")
    verification_id = (
        metadata.get("flingraVerificationId") if isinstance(metadata, dict) else None
    )
    if not isinstance(verification_id, str) and isinstance(event.get("data"), dict):
        nested_metadata = event["data"].get("metadata")
        verification_id = (
            nested_metadata.get("flingraVerificationId")
            if isinstance(nested_metadata, dict)
            else None
        )
    provider_reference = _event_reference(event, "reference_id")
    verification = None
    if isinstance(verification_id, str):
        verification = db.execute(
            text("SELECT * FROM dojah_verifications WHERE id = :id"),
            {"id": verification_id},
        ).mappings().one_or_none()
    if verification is None and provider_reference is not None:
        verification = db.execute(
            text("SELECT * FROM dojah_verifications WHERE dojah_reference = :reference"),
            {"reference": provider_reference},
        ).mappings().one_or_none()
    if verification is None:
        return {"received": True}

    latest_id = db.execute(
        text(
            """
            SELECT id FROM dojah_verifications
            WHERE account_id = :account_id
            ORDER BY created_at DESC, id DESC LIMIT 1
            """
        ),
        {"account_id": verification["account_id"]},
    ).scalar_one_or_none()
    if latest_id != verification["id"] or verification["status"] not in ACTIVE_STATUSES:
        return {"received": True}

    account_row = db.execute(
        text(
            """
            SELECT date_of_birth, gender, account_state
            FROM accounts WHERE id = :account_id
            """
        ),
        {"account_id": verification["account_id"]},
    ).mappings().one_or_none()
    if account_row is None:
        return {"received": True}
    if account_row["account_state"] in {
        "deletion_requested",
        "deleted",
        "suspended",
        "banned",
    }:
        db.execute(
            text(
                """
                UPDATE dojah_verifications
                SET status = 'abandoned', ucode = NULL,
                    result_reason = 'account_deletion_requested', completed_at = :now
                WHERE id = :id AND status IN ('starting', 'ongoing', 'pending')
                """
            ),
            {
                "id": verification["id"],
                "now": datetime.now(UTC).replace(tzinfo=None),
            },
        )
        db.commit()
        return {"received": True}

    status, reason = _verification_result(event, account_row)
    provider_status = _event_reference(event, "verification_status")
    if provider_status is None and isinstance(event.get("data"), dict):
        nested_status = event["data"].get("verification_status")
        provider_status = nested_status if isinstance(nested_status, str) else None
    file_urls = _file_urls(event)
    media_columns = {
        "document": ("document_media_id", "dojah-identity-document"),
        "document_back": ("document_back_media_id", "dojah-identity-document-back"),
        "selfie": ("selfie_media_id", "dojah-identity-selfie"),
    }
    object_keys: list[str] = []
    storage: ObjectStorage | None = None
    stored_media: dict[str, tuple[str, str, bytes]] = {}
    try:
        for name, url in file_urls.items():
            column, purpose = media_columns[name]
            if verification[column] is not None:
                continue
            downloaded, _ = await client.download_image(
                url,
                settings.media_upload_max_bytes,
            )
            normalized = _normalize_image(downloaded, settings.media_upload_max_bytes)
            media_id = uuid.uuid4().hex
            object_key = f"accounts/{verification['account_id']}/dojah/{media_id}"
            storage = storage or get_object_storage(request)
            storage.put(object_key, normalized, "image/jpeg")
            object_keys.append(object_key)
            stored_media[name] = (media_id, object_key, normalized)
    except ServiceUnavailable:
        if storage is not None:
            _cleanup_objects(storage, object_keys)
        raise
    except ApiException as exc:
        if storage is not None:
            _cleanup_objects(storage, object_keys)
        raise ServiceUnavailable("Dojah supplied an invalid verification image.") from exc

    profile_status = {
        "ongoing": "pending",
        "pending": "pending",
        "verified": "verified",
        "rejected": "rejected",
        "abandoned": verification["previous_document_status"],
    }.get(status)
    completed = (
        datetime.now(UTC).replace(tzinfo=None)
        if status in {"verified", "rejected", "abandoned"}
        else None
    )
    try:
        for name, (media_id, object_key, content) in stored_media.items():
            _, purpose = media_columns[name]
            db.execute(
                text(
                    """
                    INSERT INTO media_objects (
                        id, account_id, purpose, object_key, content_type, size_bytes, sha256
                    )
                    VALUES (
                        :id, :account_id, :purpose, :object_key, 'image/jpeg', :size_bytes, :sha256
                    )
                    """
                ),
                {
                    "id": media_id,
                    "account_id": verification["account_id"],
                    "purpose": purpose,
                    "object_key": object_key,
                    "size_bytes": len(content),
                    "sha256": hashlib.sha256(content).hexdigest(),
                },
            )

        update_values: dict[str, Any] = {
            "id": verification["id"],
            "status": status,
            "provider_status": provider_status[:32] if provider_status else None,
            "reason": reason,
            "completed_at": completed,
            "updated_at": datetime.now(UTC).replace(tzinfo=None),
        }
        media_updates = []
        for name, (column, _) in media_columns.items():
            if name in stored_media:
                media_updates.append(f"{column} = :{column}")
                update_values[column] = stored_media[name][0]
        media_sql = f", {', '.join(media_updates)}" if media_updates else ""
        result = db.execute(
            text(
                f"""
                UPDATE dojah_verifications
                SET status = :status, provider_status = :provider_status,
                    result_reason = :reason, completed_at = :completed_at,
                    updated_at = :updated_at{media_sql}
                WHERE id = :id AND status IN ('starting', 'ongoing', 'pending')
                """
            ),
            update_values,
        )
        if result.rowcount != 1:
            db.rollback()
            if storage is not None:
                _cleanup_objects(storage, object_keys)
            return {"received": True}

        if profile_status is not None:
            if status == "abandoned":
                db.execute(
                    text(
                        """
                        UPDATE profiles
                        SET document_verification = :document_status,
                            document_type = :document_type
                        WHERE account_id = :account_id
                          AND document_verification = 'pending'
                          AND document_type = :verification_type
                        """
                    ),
                    {
                        "document_status": verification["previous_document_status"],
                        "document_type": verification["previous_document_type"],
                        "account_id": verification["account_id"],
                        "verification_type": verification["document_type"],
                    },
                )
            else:
                db.execute(
                    text(
                        """
                        UPDATE profiles
                        SET document_verification = :document_status,
                            document_type = :document_type
                        WHERE account_id = :account_id
                        """
                    ),
                    {
                        "document_status": profile_status,
                        "document_type": verification["document_type"],
                        "account_id": verification["account_id"],
                    },
                )
        record_audit_event(
            db,
            request,
            event_type="identity_verification.dojah.completed",
            actor_type="system",
            actor_id=None,
            subject_account_id=verification["account_id"],
            outcome="failure" if status == "rejected" else "success",
            metadata={
                "verificationId": verification["id"],
                "status": status,
                "reason": reason,
                "archivedFileCount": len(stored_media),
            },
        )
        db.commit()
    except SQLAlchemyError as exc:
        db.rollback()
        if storage is not None:
            _cleanup_objects(storage, object_keys)
        raise ServiceUnavailable("Could not save the Dojah verification result.") from exc

    return {"received": True}
