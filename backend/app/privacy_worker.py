import json
import logging
import argparse
import time
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import bindparam, inspect, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.database import get_engine
from app.errors import ServiceUnavailable
from app.routes.calls import process_call_lifecycle
from app.routes.chat import expire_pending_meetup_payments
from app.routes.commerce import reconcile_pending_wallet_top_ups
from app.routes.livestreams import process_live_stream_lifecycle
from app.routes.payouts import process_deferred_payout_webhooks, reconcile_initiating_payouts
from app.storage import CloudinaryObjectStorage, ObjectStorage

logger = logging.getLogger("uvicorn.error")
PROCESSING_TIMEOUT = timedelta(minutes=15)
EXPORT_TABLES: dict[str, tuple[str, tuple[str, ...]]] = {
    "emergency_contacts": ("account_id", ("id", "name", "phone", "relationship", "created_at")),
    "safety_check_ins": (
        "account_id",
        ("id", "message", "location_link", "status", "notified_contacts_json", "created_at"),
    ),
    "member_posts": (
        "author_id",
        ("id", "photos", "video_url", "caption", "visibility", "price_kobo", "created_at"),
    ),
    "post_likes": ("account_id", ("post_id", "created_at")),
    "member_statuses": ("author_id", ("id", "media_url", "media_kind", "created_at", "expires_at")),
    "media_objects": ("account_id", ("id", "purpose", "content_type", "size_bytes", "created_at")),
    "dojah_verifications": (
        "account_id",
        (
            "id",
            "document_type",
            "status",
            "provider_status",
            "result_reason",
            "consent_version",
            "consented_at",
            "document_media_id",
            "document_back_media_id",
            "selfie_media_id",
            "created_at",
            "completed_at",
        ),
    ),
    "wallet_accounts": ("account_id", ("balance_kobo", "updated_at")),
    "wallet_transactions": (
        "account_id",
        ("id", "transaction_type", "amount_kobo", "description", "status", "created_at"),
    ),
    "wallet_payment_intents": (
        "account_id",
        ("id", "reference", "amount_kobo", "currency", "status", "created_at", "settled_at"),
    ),
    "gift_inventory": ("account_id", ("gift_type_id", "quantity")),
    "payout_requests": ("account_id", ("id", "reference", "amount_kobo", "status", "created_at")),
    "payout_bank_accounts": (
        "account_id",
        ("bank_name", "account_name", "account_last4", "created_at"),
    ),
    "referral_codes": ("account_id", ("code", "created_at")),
    "call_credit_accounts": ("account_id", ("balance", "updated_at")),
    "call_credit_transactions": (
        "account_id",
        (
            "id",
            "call_id",
            "tick_number",
            "transaction_type",
            "amount",
            "description",
            "created_at",
        ),
    ),
    "live_stream_participants": (
        "account_id",
        ("stream_id", "role", "joined_at", "last_seen_at"),
    ),
}
PROFILE_EXPORT_COLUMNS = (
    "account_id",
    "username",
    "username_changed_at",
    "display_name_changed_at",
    "display_name",
    "bio",
    "photos",
    "videos",
    "age_range",
    "area",
    "distance_km",
    "interests",
    "discoverable_by",
    "wants_to_discover",
    "identity",
    "show_identity",
    "subscription_tier",
    "moderation_status",
    "two_factor_enabled",
    "two_factor_method",
    "onboarding_complete",
    "document_verification",
    "document_type",
    "vip_expires_at",
    "created_at",
    "updated_at",
    "latitude",
    "longitude",
    "live_latitude",
    "live_longitude",
    "location_shared_at",
    "demo_cohort_id",
)


def _now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


def _export_account_data(db: Session, account_id: str) -> dict[str, Any]:
    account = db.execute(
        text(
            """
            SELECT id, email, identifier, identifier_type, date_of_birth, gender,
                   terms_version, privacy_version, email_verified, account_state, created_at
            FROM accounts WHERE id = :account_id
            """
        ),
        {"account_id": account_id},
    ).mappings().one_or_none()
    if account is None:
        raise ValueError("The account associated with this export no longer exists.")
    profile = db.execute(
        text(
            f"SELECT {', '.join(PROFILE_EXPORT_COLUMNS)} "
            "FROM profiles WHERE account_id = :account_id"
        ),
        {"account_id": account_id},
    ).mappings().one_or_none()
    profile_export = dict(profile) if profile is not None else None
    export: dict[str, Any] = {
        "account": dict(account),
        "profile": profile_export,
        "data": {},
    }

    tables = set(inspect(db.get_bind()).get_table_names())
    for table, (column, columns) in EXPORT_TABLES.items():
        if table not in tables:
            continue
        rows = db.execute(
            text(
                f"SELECT {', '.join(columns)} FROM {table} "
                f"WHERE {column} = :account_id"
            ),
            {"account_id": account_id},
        ).mappings()
        export["data"][table] = [dict(row) for row in rows]

    for table, where in {
        # Export only records authored by the requester so reporter/blocker identities stay private.
        "safety_blocks": "blocker_id = :account_id",
        "safety_reports": "reporter_id = :account_id",
        "received_gifts": "sender_id = :account_id OR recipient_id = :account_id",
        "meetup_payments": "payer_id = :account_id OR recipient_id = :account_id",
        "referral_rewards": (
            "referred_account_id = :account_id OR referrer_account_id = :account_id"
        ),
        "privacy_requests": "account_id = :account_id",
        "video_unlocks": "viewer_id = :account_id OR creator_id = :account_id",
        "member_post_unlocks": "buyer_id = :account_id OR creator_id = :account_id",
        "call_sessions": "caller_id = :account_id OR callee_id = :account_id",
        "live_stream_join_requests": "requester_id = :account_id",
        "live_stream_messages": (
            "author_id = :account_id OR stream_id IN "
            "(SELECT id FROM live_streams WHERE host_account_id = :account_id)"
        ),
    }.items():
        if table not in tables:
            continue
        columns = {
            "safety_blocks": ("blocker_id", "blocked_id", "created_at"),
            "safety_reports": ("id", "reporter_id", "target_account_id", "reason", "description", "status", "created_at"),
            "received_gifts": ("id", "recipient_id", "sender_id", "gift_type_id", "value_kobo", "redeemed", "created_at"),
            "meetup_payments": (
                "id",
                "payer_id",
                "recipient_id",
                "amount_kobo",
                "status",
                "funds_reserved",
                "payer_confirmed_at",
                "recipient_confirmed_at",
                "expires_at",
                "created_at",
                "resolved_at",
            ),
            "referral_rewards": (
                "referred_account_id",
                "referrer_account_id",
                "referral_code",
                "bonus_kobo",
                "created_at",
            ),
            "privacy_requests": ("id", "request_type", "status", "created_at", "updated_at"),
            "video_unlocks": ("id", "viewer_id", "creator_id", "media_id", "price_kobo", "created_at"),
            "member_post_unlocks": (
                "post_id", "buyer_id", "creator_id", "price_kobo", "created_at",
            ),
            "call_sessions": (
                "id", "caller_id", "callee_id", "call_type", "status", "started_at",
                "ended_at", "billed_ticks", "created_at",
            ),
            "live_stream_join_requests": (
                "id", "stream_id", "requester_id", "status", "created_at", "responded_at",
            ),
            "live_stream_messages": (
                "id", "stream_id", "author_id", "kind", "message_text", "gift_id", "created_at",
            ),
        }[table]
        rows = db.execute(
            text(f"SELECT {', '.join(columns)} FROM {table} WHERE {where}"),
            {"account_id": account_id},
        ).mappings()
        export["data"][table] = [dict(row) for row in rows]

    thread_ids = db.execute(
        text(
            """
            SELECT id FROM chat_threads
            WHERE participant_a_id = :account_id OR participant_b_id = :account_id
            """
        ),
        {"account_id": account_id},
    ).scalars().all()
    export["data"]["chat_threads"] = [
        dict(row)
        for row in db.execute(
            text(
                """
                SELECT id, participant_a_id, participant_b_id, created_at, last_message_at
                FROM chat_threads
                WHERE participant_a_id = :account_id OR participant_b_id = :account_id
                """
            ),
            {"account_id": account_id},
        ).mappings()
    ]
    if thread_ids:
        export["data"]["chat_messages"] = [
            dict(row)
            for row in db.execute(
                text(
                    """
                    SELECT id, thread_id, author_id, message_text, attachment_json, payment_id, created_at
                    FROM chat_messages
                    WHERE thread_id IN :thread_ids
                    ORDER BY created_at, id
                    """
                ).bindparams(bindparam("thread_ids", expanding=True)),
                {"thread_ids": tuple(thread_ids)},
            ).mappings()
        ]
    else:
        export["data"]["chat_messages"] = []

    return export


def _process_export(db: Session, request: dict[str, Any]) -> None:
    result = _export_account_data(db, str(request["account_id"]))
    db.execute(
        text(
            """
            UPDATE privacy_requests
            SET result_json = :result_json, status = 'completed', updated_at = :now
            WHERE id = :id AND status = 'processing'
            """
        ),
        {
            "id": request["id"],
            "result_json": json.dumps(result, default=str, separators=(",", ":")),
            "now": _now(),
        },
    )
    db.commit()


def _process_deletion(
    db: Session,
    request: dict[str, Any],
    settings: Settings,
    media_storage: ObjectStorage | None,
) -> None:
    account_id = str(request["account_id"])
    tables = set(inspect(db.get_bind()).get_table_names())
    now = _now()
    for table, statement in {
        "sessions": "UPDATE sessions SET revoked_at = :now WHERE account_id = :account_id AND revoked_at IS NULL",
        "email_verification_tokens": "DELETE FROM email_verification_tokens WHERE account_id = :account_id",
        "password_reset_tokens": "DELETE FROM password_reset_tokens WHERE account_id = :account_id",
        "two_factor_challenges": "DELETE FROM two_factor_challenges WHERE account_id = :account_id",
        "payout_bank_accounts": "DELETE FROM payout_bank_accounts WHERE account_id = :account_id",
        "realtime_events": "DELETE FROM realtime_events WHERE recipient_id = :account_id",
    }.items():
        if table in tables:
            db.execute(text(statement), {"account_id": account_id, "now": now})
    if "profiles" in tables:
        db.execute(
            text(
                """
                UPDATE profiles
                SET totp_secret = NULL, two_factor_enabled = FALSE,
                    two_factor_method = NULL, display_name = '', username = :username,
                    bio = '', photos = '[]', videos = NULL, interests = '[]',
                    area = '', latitude = NULL, longitude = NULL,
                    live_latitude = NULL, live_longitude = NULL, location_shared_at = NULL,
                    identity = 'private', show_identity = FALSE,
                    document_verification = 'unverified', document_type = NULL
                WHERE account_id = :account_id
                """
            ),
            {"account_id": account_id, "username": f"deleted_{account_id[:20]}"},
        )
    if "chat_messages" in tables:
        db.execute(
            text(
                """
                DELETE FROM chat_messages
                WHERE author_id = :account_id
                   OR thread_id IN (
                       SELECT id FROM chat_threads
                       WHERE participant_a_id = :account_id OR participant_b_id = :account_id
                   )
                """
            ),
            {"account_id": account_id},
        )
    if "chat_threads" in tables:
        db.execute(
            text(
                """
                UPDATE chat_threads SET last_message_at = created_at
                WHERE participant_a_id = :account_id OR participant_b_id = :account_id
                """
            ),
            {"account_id": account_id},
        )
    if "chat_interest_requests" in tables:
        db.execute(
            text(
                "DELETE FROM chat_interest_requests "
                "WHERE sender_id = :account_id OR recipient_id = :account_id"
            ),
            {"account_id": account_id},
        )
    for table in (
        "post_likes",
        "member_posts",
        "member_statuses",
        "emergency_contacts",
        "safety_check_ins",
        "safety_blocks",
        "live_stream_messages",
    ):
        if table not in tables:
            continue
        if table == "post_likes":
            db.execute(
                text(
                    """
                    DELETE FROM post_likes
                    WHERE account_id = :account_id OR post_id IN (
                        SELECT id FROM member_posts WHERE author_id = :account_id
                    )
                    """
                ),
                {"account_id": account_id},
            )
            continue
        owner_column = {
            "member_posts": "author_id",
            "member_statuses": "author_id",
            "emergency_contacts": "account_id",
            "safety_check_ins": "account_id",
            "safety_blocks": "blocker_id",
            "live_stream_messages": "author_id",
        }[table]
        if table == "safety_blocks":
            db.execute(
                text(
                    "DELETE FROM safety_blocks "
                    "WHERE blocker_id = :account_id OR blocked_id = :account_id"
                ),
                {"account_id": account_id},
            )
        else:
            db.execute(
                text(f"DELETE FROM {table} WHERE {owner_column} = :account_id"),
                {"account_id": account_id},
            )
    if "media_upload_intents" in tables:
        pending_uploads = db.execute(
            text(
                """
                SELECT object_key, content_type
                FROM media_upload_intents
                WHERE account_id = :account_id
                """
            ),
            {"account_id": account_id},
        ).mappings().all()
        if pending_uploads:
            storage = media_storage or CloudinaryObjectStorage(settings)
            for upload in pending_uploads:
                storage.delete(upload["object_key"], upload["content_type"])
        db.execute(
            text("DELETE FROM media_upload_intents WHERE account_id = :account_id"),
            {"account_id": account_id},
        )
    if "media_objects" in tables:
        all_media = db.execute(
            text("SELECT object_key, content_type FROM media_objects WHERE account_id = :account_id"),
            {"account_id": account_id},
        ).mappings().all()
        if all_media:
            storage = media_storage or CloudinaryObjectStorage(settings)
            for media in all_media:
                storage.delete(media["object_key"], media["content_type"])
        db.execute(
            text("DELETE FROM media_objects WHERE account_id = :account_id"),
            {"account_id": account_id},
        )
    if "privacy_requests" in tables:
        db.execute(
            text(
                """
                UPDATE privacy_requests
                SET status = 'cancelled', result_json = NULL, updated_at = :now
                WHERE account_id = :account_id AND id != :request_id
                """
            ),
            {"account_id": account_id, "request_id": request["id"], "now": now},
        )
    if "live_streams" in tables:
        db.execute(
            text(
                "UPDATE live_streams SET title = 'Deleted account stream' "
                "WHERE host_account_id = :account_id"
            ),
            {"account_id": account_id},
        )
    if "safety_reports" in tables:
        db.execute(
            text(
                """
                UPDATE safety_reports
                SET description = CASE WHEN reporter_id = :account_id THEN NULL ELSE description END
                WHERE reporter_id = :account_id OR target_account_id = :account_id
                """
            ),
            {"account_id": account_id},
        )
    if "meetup_payments" in tables:
        db.execute(
            text(
                """
                UPDATE meetup_payments
                SET payer_name = CASE WHEN payer_id = :account_id THEN 'Deleted account' ELSE payer_name END,
                    recipient_name = CASE WHEN recipient_id = :account_id THEN 'Deleted account' ELSE recipient_name END
                WHERE payer_id = :account_id OR recipient_id = :account_id
                """
            ),
            {"account_id": account_id},
        )
    if "call_sessions" in tables:
        db.execute(
            text(
                """
                UPDATE call_sessions
                SET status = 'ended', ended_at = COALESCE(ended_at, :now), room_closed_at = :now
                WHERE (caller_id = :account_id OR callee_id = :account_id)
                  AND status IN ('ringing', 'connecting', 'active')
                """
            ),
            {"account_id": account_id, "now": now},
        )
    if "live_streams" in tables:
        db.execute(
            text(
                """
                UPDATE live_streams
                SET status = 'ended', ended_at = COALESCE(ended_at, :now), room_closed_at = :now
                WHERE host_account_id = :account_id AND status = 'live'
                """
            ),
            {"account_id": account_id, "now": now},
        )
        if "live_stream_join_requests" in tables:
            db.execute(
                text(
                    """
                    UPDATE live_stream_join_requests
                    SET status = 'expired', responded_at = :now
                    WHERE status = 'pending'
                      AND stream_id IN (SELECT id FROM live_streams WHERE host_account_id = :account_id)
                    """
                ),
                {"account_id": account_id, "now": now},
            )
        if "live_stream_participants" in tables:
            db.execute(
                text(
                    """
                    DELETE FROM live_stream_participants
                    WHERE stream_id IN (SELECT id FROM live_streams WHERE host_account_id = :account_id)
                    """
                ),
                {"account_id": account_id},
            )
    if "media_objects" in tables:
        dojah_media = db.execute(
            text(
                """
                SELECT object_key, content_type
                FROM media_objects
                WHERE account_id = :account_id
                  AND purpose IN (
                      'dojah-identity-document',
                      'dojah-identity-document-back',
                      'dojah-identity-selfie'
                  )
                """
            ),
            {"account_id": account_id},
        ).mappings().all()
        if dojah_media:
            storage = media_storage or CloudinaryObjectStorage(settings)
            for media in dojah_media:
                storage.delete(media["object_key"], media["content_type"])
        if "dojah_verifications" in tables:
            db.execute(
                text(
                    """
                    UPDATE dojah_verifications
                    SET local_reference = id, dojah_reference = NULL, ucode = NULL,
                        document_media_id = NULL, document_back_media_id = NULL,
                        selfie_media_id = NULL, status = 'abandoned',
                        result_reason = 'account_deleted'
                    WHERE account_id = :account_id
                    """
                ),
                {"account_id": account_id},
            )
        db.execute(
            text(
                """
                DELETE FROM media_objects
                WHERE account_id = :account_id
                  AND purpose IN (
                      'dojah-identity-document',
                      'dojah-identity-document-back',
                      'dojah-identity-selfie'
                  )
                """
            ),
            {"account_id": account_id},
        )
    db.execute(
        text(
            """
            UPDATE accounts
            SET account_state = 'deleted',
                email = NULL,
                identifier = :identifier,
                identifier_type = 'email',
                google_sub = NULL,
                password_hash = :invalid_password_hash,
                date_of_birth = '1970-01-01',
                gender = 'man',
                emergency_contact_name = NULL,
                emergency_contact_phone_e164 = NULL,
                login_failed_attempts = 0,
                locked_until = NULL
            WHERE id = :account_id AND account_state = 'deletion_requested'
            """
        ),
        {
            "account_id": account_id,
            "identifier": f"deleted-{uuid.uuid4().hex}",
            "invalid_password_hash": "deleted-account",
        },
    )
    db.execute(
        text(
            """
            UPDATE privacy_requests
            SET status = 'completed', updated_at = :now
            WHERE id = :request_id AND status = 'processing'
            """
        ),
        {"request_id": request["id"], "now": _now()},
    )
    db.commit()


def process_privacy_requests(
    db: Session,
    settings: Settings,
    *,
    limit: int = 25,
    media_storage: ObjectStorage | None = None,
) -> int:
    if not 1 <= limit <= 100:
        raise ValueError("The worker limit must be between 1 and 100.")
    cutoff = _now() - PROCESSING_TIMEOUT
    db.execute(
        text("DELETE FROM realtime_events WHERE created_at < :cutoff"),
        {"cutoff": _now() - timedelta(days=7)},
    )
    suffix = " FOR UPDATE SKIP LOCKED" if db.get_bind().dialect.name != "sqlite" else ""
    rows = db.execute(
        text(
            """
            SELECT id, account_id, request_type
            FROM privacy_requests
            WHERE status = 'queued'
               OR (status = 'processing' AND updated_at < :cutoff)
            ORDER BY created_at, id
            LIMIT :limit
            """
            + suffix
        ),
        {"cutoff": cutoff, "limit": limit},
    ).mappings().all()
    requests = [dict(row) for row in rows]
    for request in requests:
        db.execute(
            text(
                """
                UPDATE privacy_requests
                SET status = 'processing', updated_at = :now
                WHERE id = :id
                """
            ),
            {"id": request["id"], "now": _now()},
        )
    db.commit()

    processed = 0
    for request in requests:
        try:
            if request["request_type"] == "data_export":
                _process_export(db, request)
            elif request["request_type"] == "account_deletion":
                _process_deletion(db, request, settings, media_storage)
            else:
                raise ValueError(f"Unknown privacy request type: {request['request_type']}")
        except ServiceUnavailable as exc:
            db.rollback()
            db.execute(
                text(
                    """
                    UPDATE privacy_requests
                    SET status = 'queued', updated_at = :now
                    WHERE id = :id AND status = 'processing'
                    """
                ),
                {"id": request["id"], "now": _now()},
            )
            db.commit()
            logger.error("Privacy request %s will be retried: %s", request["id"], exc.message)
            continue
        except (SQLAlchemyError, ValueError, OSError) as exc:
            db.rollback()
            db.execute(
                text(
                    """
                    UPDATE privacy_requests
                    SET status = 'failed', updated_at = :now
                    WHERE id = :id AND status = 'processing'
                    """
                ),
                {"id": request["id"], "now": _now()},
            )
            db.commit()
            logger.exception("Privacy request %s failed.", request["id"], exc_info=exc)
            continue
        processed += 1
    return processed


def main() -> None:
    parser = argparse.ArgumentParser(description="Process queued Flingra privacy requests.")
    parser.add_argument("--limit", type=int, default=25)
    parser.add_argument("--watch", action="store_true", help="Run continuously for call billing and queued jobs.")
    parser.add_argument("--interval", type=float, default=5.0, help="Seconds between worker runs.")
    args = parser.parse_args()
    if args.interval <= 0:
        parser.error("--interval must be greater than zero.")
    if args.limit < 1:
        parser.error("--limit must be greater than zero.")
    settings = get_settings()
    engine = get_engine(settings)
    last_wallet_top_up_reconciliation = 0.0
    while True:
        with Session(engine, expire_on_commit=False) as db:
            processed = process_privacy_requests(db, settings, limit=args.limit)
            expired_meetup_payments = 0
            try:
                expired_meetup_payments = expire_pending_meetup_payments(db, limit=args.limit)
            except SQLAlchemyError:
                db.rollback()
                logger.exception("Meetup proposal expiry worker failed.")
            calls_processed = 0
            streams_processed = 0
            payouts_reconciled = 0
            try:
                calls_processed = process_call_lifecycle(db, limit=args.limit)
            except ServiceUnavailable as exc:
                logger.error("Call lifecycle worker failed: %s", exc.message)
            wallet_top_ups_reconciled = 0
            try:
                streams_processed = process_live_stream_lifecycle(db, limit=args.limit)
            except ServiceUnavailable as exc:
                logger.error("Livestream lifecycle worker failed: %s", exc.message)
            if settings.payment_provider == "paystack" and settings.paystack_secret_key is not None:
                if time.monotonic() - last_wallet_top_up_reconciliation >= 60:
                    try:
                        wallet_top_ups_reconciled = reconcile_pending_wallet_top_ups(
                            db,
                            settings,
                            limit=min(args.limit, 10),
                        )
                    except ServiceUnavailable as exc:
                        logger.error("Wallet top-up reconciliation worker failed: %s", exc.message)
                    except SQLAlchemyError:
                        db.rollback()
                        logger.exception("Wallet top-up reconciliation worker failed.")
                    finally:
                        last_wallet_top_up_reconciliation = time.monotonic()
                try:
                    payouts_reconciled += process_deferred_payout_webhooks(db, limit=args.limit)
                    payouts_reconciled += reconcile_initiating_payouts(db, settings, limit=args.limit)
                except ServiceUnavailable as exc:
                    logger.error("Payout reconciliation worker failed: %s", exc.message)
                except SQLAlchemyError:
                    db.rollback()
                    logger.exception("Payout reconciliation worker failed.")
        logger.info(
            "Background worker completed: privacy_requests=%d meetup_proposals_expired=%d calls=%d livestreams=%d wallet_top_ups_reconciled=%d payouts_reconciled=%d",
            processed,
            expired_meetup_payments,
            calls_processed,
            streams_processed,
            wallet_top_ups_reconciled,
            payouts_reconciled,
        )
        if not args.watch:
            break
        time.sleep(args.interval)


if __name__ == "__main__":
    main()
