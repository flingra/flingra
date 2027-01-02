import json
import re
import uuid
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request
from sqlalchemy import bindparam, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.audit import record_audit_event
from app.config import Settings
from app.dependencies import db_session
from app.errors import ApiException
from app.feature_schemas import (
    PhotoPostPricingRequest,
    PostCreateRequest,
    PostResponse,
    PostVisibilityUpdateRequest,
    StatusResponse,
)
from app.routes.auth import IdentityVerifiedAccount, SettingsDependency, require_csrf
from app.routes.profiles import _viewer_profile, _visible_profile_rows
from app.wallet import credit_wallet, debit_wallet, ensure_wallet_account

router = APIRouter(tags=["content"])
DbSession = Annotated[Session, Depends(db_session)]
MEDIA_URL_PATTERN = re.compile(r"^/media/([0-9a-f]{32})$")
STATUS_LIFETIME_HOURS = 24
POST_SELECT = """
    SELECT p.id, p.author_id, p.photos, p.video_url, p.caption, p.created_at, p.visibility,
           :viewer_id AS viewer_id,
           p.price_kobo,
           (SELECT COUNT(*) FROM post_likes l WHERE l.post_id = p.id) AS like_count,
           EXISTS(
               SELECT 1 FROM post_likes l
               WHERE l.post_id = p.id AND l.account_id = :viewer_id
           ) AS liked_by_me,
           EXISTS(
               SELECT 1 FROM member_post_unlocks u
               WHERE u.post_id = p.id AND u.buyer_id = :viewer_id
           ) AS has_unlock
    FROM member_posts p
"""


def _now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


def _require_ready(account: dict[str, Any]) -> None:
    if not account["email_verified"]:
        raise ApiException("CONTACT_NOT_VERIFIED", "Verify your contact before posting.", 403)
    if not account["onboarding_complete"]:
        raise ApiException("ONBOARDING_REQUIRED", "Complete onboarding before posting.", 403)


def _read_posts(
    db: Session,
    author_id: str,
    viewer_id: str,
    *,
    include_private: bool,
) -> list[PostResponse]:
    visibility_condition = "" if include_private else "AND p.visibility = 'public'"
    rows = db.execute(
        text(f"{POST_SELECT} WHERE p.author_id = :author_id {visibility_condition} ORDER BY p.created_at DESC, p.id"),
        {"author_id": author_id, "viewer_id": viewer_id},
    ).mappings()
    return [_post_from_row(row) for row in rows]


def _post_from_row(row: Any) -> PostResponse:
    photos = json.loads(row["photos"]) if isinstance(row["photos"], str) else row["photos"]
    locked = (
        row["price_kobo"] is not None
        and str(row["author_id"]) != str(row["viewer_id"])
        and not bool(row["has_unlock"])
    )
    return PostResponse(
        id=str(row["id"]),
        author_id=str(row["author_id"]),
        photos=[] if locked else photos,
        video=None if locked else row["video_url"],
        caption=row["caption"],
        created_at=row["created_at"],
        visibility=row["visibility"],
        like_count=int(row["like_count"]),
        liked_by_me=bool(row["liked_by_me"]),
        locked=locked,
        unlocked=not locked,
        price_naira=int(row["price_kobo"]) // 100 if row["price_kobo"] is not None else None,
        photo_count=len(photos),
    )


def _require_visible_post_author(
    db: Session,
    account: dict[str, Any],
    profile_id: str,
    settings: Settings,
) -> None:
    if profile_id == account["id"]:
        return
    viewer = _viewer_profile(db, str(account["id"]))
    visible_rows = _visible_profile_rows(
        db,
        str(account["id"]),
        viewer["identity"],
        settings.demo_profiles_enabled,
        profile_id=profile_id,
        opposite_gender_only=True,
    )
    if not visible_rows:
        raise ApiException("PROFILE_NOT_FOUND", "This profile is unavailable.", 404)


def _post_response(db: Session, post_id: str, viewer_id: str) -> PostResponse:
    posts = _read_post_by_id(db, post_id, viewer_id)
    if posts is None:
        raise ApiException("POST_NOT_FOUND", "This post is unavailable.", 404)
    return posts


def _read_post_by_id(db: Session, post_id: str, viewer_id: str) -> PostResponse | None:
    row = db.execute(
        text(f"{POST_SELECT} WHERE p.id = :post_id"),
        {"post_id": post_id, "viewer_id": viewer_id},
    ).mappings().first()
    if row is None:
        return None
    return _post_from_row(row)


def _owned_profile_photo_ids(db: Session, account_id: str, media_urls: list[str]) -> list[str]:
    media_ids: list[str] = []
    for url in media_urls:
        match = MEDIA_URL_PATTERN.fullmatch(url)
        if match is None:
            raise ApiException("MEDIA_NOT_FOUND", "Only your uploaded profile photos can be posted.", 400)
        media_ids.append(match.group(1))
    if len(set(media_ids)) != len(media_ids):
        raise ApiException("DUPLICATE_MEDIA", "A post cannot contain the same photo more than once.", 400)
    if not media_ids:
        return []
    rows = db.execute(
        text(
            """
            SELECT id FROM media_objects
            WHERE account_id = :account_id AND purpose = 'profile-photo'
              AND id IN :media_ids
            """
        ).bindparams(bindparam("media_ids", expanding=True)),
        {"account_id": account_id, "media_ids": media_ids},
    ).scalars().all()
    if len(rows) != len(media_ids):
        raise ApiException("MEDIA_NOT_FOUND", "One or more photos are unavailable.", 404)
    return media_ids


def _owned_post_video_url(db: Session, account_id: str, media_url: str | None) -> str | None:
    if media_url is None:
        return None
    match = MEDIA_URL_PATTERN.fullmatch(media_url)
    if match is None:
        raise ApiException("MEDIA_NOT_FOUND", "Upload your video before posting it.", 400)
    owned = db.execute(
        text(
            """
            SELECT 1 FROM media_objects
            WHERE id = :media_id AND account_id = :account_id AND purpose = 'post-video'
            """
        ),
        {"media_id": match.group(1), "account_id": account_id},
    ).first()
    if owned is None:
        raise ApiException("MEDIA_NOT_FOUND", "This video is unavailable.", 404)
    return media_url


def _photo_post_pricing(db: Session) -> dict[str, int]:
    row = db.execute(
        text(
            """
            SELECT min_price_naira, max_price_naira
            FROM photo_post_pricing
            WHERE id = 1
            """
        )
    ).mappings().first()
    if row is None:
        raise ApiException("PHOTO_POST_PRICING_UNAVAILABLE", "Photo-post pricing is not configured.", 503)
    return {
        "minPriceNaira": int(row["min_price_naira"]),
        "maxPriceNaira": int(row["max_price_naira"]),
    }


@router.get("/posts/photo-pricing")
def get_photo_post_pricing(db: DbSession) -> dict[str, int]:
    return _photo_post_pricing(db)


@router.get("/posts/me", response_model=list[PostResponse])
def list_my_posts(
    request: Request,
    account: IdentityVerifiedAccount,
    db: DbSession,
) -> list[PostResponse]:
    _require_ready(account)
    posts = _read_posts(db, account.account_id, account.account_id, include_private=True)
    record_audit_event(
        db,
        request,
        event_type="content.own_posts_viewed",
        actor_type="user",
        actor_id=account.account_id,
        subject_account_id=account.account_id,
        outcome="success",
    )
    db.commit()
    return posts


@router.get("/posts/profile/{profile_id}", response_model=list[PostResponse])
def list_profile_posts(
    profile_id: str,
    request: Request,
    account: IdentityVerifiedAccount,
    db: DbSession,
    settings: SettingsDependency,
) -> list[PostResponse]:
    _require_ready(account)
    _require_visible_post_author(db, account, profile_id, settings)
    posts = _read_posts(
        db,
        profile_id,
        account.account_id,
        include_private=profile_id == account.account_id,
    )
    record_audit_event(
        db,
        request,
        event_type="content.profile_posts_viewed",
        actor_type="user",
        actor_id=account.account_id,
        subject_account_id=profile_id,
        outcome="success",
        metadata={"resultCount": len(posts)},
    )
    db.commit()
    return posts


@router.post(
    "/posts",
    response_model=PostResponse,
    status_code=201,
    dependencies=[Depends(require_csrf)],
)
def create_post(
    body: PostCreateRequest,
    request: Request,
    account: IdentityVerifiedAccount,
    db: DbSession,
) -> PostResponse:
    _require_ready(account)
    gender = db.execute(
        text("SELECT gender FROM accounts WHERE id = :account_id"),
        {"account_id": account.account_id},
    ).scalar_one_or_none()
    if gender is None:
        raise ApiException("NO_PROFILE", "Finish onboarding before creating a post.", 404)
    if gender != "woman":
        raise ApiException(
            "CONTENT_CREATION_RESTRICTED",
            "Only women can create photo and video posts.",
            403,
        )
    if body.price_naira is not None and (
        body.visibility != "public" or not body.photos or body.video is not None
    ):
        raise ApiException(
            "INVALID_PAID_POST",
            "Paid posts must be public photo-only posts with at least one photo.",
            400,
        )
    if body.price_naira is None and len(body.photos) < 3 and not body.video:
        raise ApiException("POST_MEDIA_REQUIRED", "Add at least 3 photos or 1 video to post.")
    price_kobo = None
    if body.price_naira is not None:
        pricing = _photo_post_pricing(db)
        if not pricing["minPriceNaira"] <= body.price_naira <= pricing["maxPriceNaira"]:
            raise ApiException(
                "PHOTO_POST_PRICE_OUT_OF_RANGE",
                "The photo-post price is outside the configured range.",
                400,
            )
        price_kobo = body.price_naira * 100
    _owned_profile_photo_ids(db, account.account_id, body.photos)
    video_url = _owned_post_video_url(db, account.account_id, body.video)
    post_id = uuid.uuid4().hex
    created_at = _now()
    db.execute(
        text(
            """
            INSERT INTO member_posts (
                id, author_id, photos, video_url, caption, visibility, price_kobo, created_at
            )
            VALUES (
                :id, :author_id, :photos, :video_url, :caption, :visibility, :price_kobo, :created_at
            )
            """
        ),
        {
            "id": post_id,
            "author_id": account.account_id,
            "photos": json.dumps(body.photos, separators=(",", ":")),
            "video_url": video_url,
            "caption": body.caption.strip() if body.caption else None,
            "visibility": body.visibility,
            "price_kobo": price_kobo,
            "created_at": created_at,
        },
    )
    record_audit_event(
        db,
        request,
        event_type="content.post_created",
        actor_type="user",
        actor_id=account.account_id,
        subject_account_id=account.account_id,
        outcome="success",
        metadata={
            "postId": post_id,
            "photoCount": len(body.photos),
            "hasVideo": video_url is not None,
            "priceKobo": price_kobo,
        },
    )
    db.commit()
    return PostResponse(
        id=post_id,
        author_id=account.account_id,
        photos=body.photos,
        video=video_url,
        caption=body.caption.strip() if body.caption else None,
        created_at=created_at,
        visibility=body.visibility,
        locked=False,
        unlocked=True,
        price_naira=body.price_naira,
        photo_count=len(body.photos),
    )


@router.post(
    "/posts/{post_id}/unlock",
    response_model=PostResponse,
    dependencies=[Depends(require_csrf)],
)
def unlock_photo_post(
    post_id: str,
    request: Request,
    account: IdentityVerifiedAccount,
    db: DbSession,
    settings: SettingsDependency,
) -> PostResponse:
    _require_ready(account)
    post_lock = "" if db.get_bind().dialect.name == "sqlite" else " FOR UPDATE"
    post = db.execute(
        text(
            f"""
            SELECT id, author_id, price_kobo
            FROM member_posts
            WHERE id = :post_id AND visibility = 'public'
            {post_lock}
            """
        ),
        {"post_id": post_id},
    ).mappings().first()
    if post is None or post["price_kobo"] is None:
        raise ApiException("POST_NOT_FOUND", "This post is unavailable.", 404)
    creator_id = str(post["author_id"])
    if creator_id == account.account_id:
        raise ApiException("POST_UNLOCK_FORBIDDEN", "You cannot purchase your own post.", 400)
    _require_visible_post_author(db, account, creator_id, settings)
    blocked = db.execute(
        text(
            """
            SELECT 1 FROM safety_blocks
            WHERE (blocker_id = :viewer AND blocked_id = :creator)
               OR (blocker_id = :creator AND blocked_id = :viewer)
            LIMIT 1
            """
        ),
        {"viewer": account.account_id, "creator": creator_id},
    ).first()
    if blocked is not None:
        raise ApiException("POST_NOT_FOUND", "This post is unavailable.", 404)

    ensure_wallet_account(db, account.account_id)
    if db.get_bind().dialect.name != "sqlite":
        db.execute(
            text("SELECT account_id FROM wallet_accounts WHERE account_id = :id FOR UPDATE"),
            {"id": account.account_id},
        ).first()
    existing = db.execute(
        text(
            """
            SELECT 1 FROM member_post_unlocks
            WHERE post_id = :post_id AND buyer_id = :buyer_id
            """
        ),
        {"post_id": post_id, "buyer_id": account.account_id},
    ).first()
    if existing is not None:
        return _post_response(db, post_id, account.account_id)

    price_kobo = int(post["price_kobo"])
    debit_wallet(
        db,
        account.account_id,
        price_kobo,
        transaction_type="photo-post-unlock",
        description="Purchased permanent access to a photo post",
    )
    db.execute(
        text(
            """
            INSERT INTO member_post_unlocks (post_id, buyer_id, creator_id, price_kobo, created_at)
            VALUES (:post_id, :buyer_id, :creator_id, :price_kobo, :created_at)
            """
        ),
        {
            "post_id": post_id,
            "buyer_id": account.account_id,
            "creator_id": creator_id,
            "price_kobo": price_kobo,
            "created_at": _now(),
        },
    )
    credit_wallet(
        db,
        creator_id,
        price_kobo,
        transaction_type="photo-post-sale",
        description="Earnings from a photo post unlock",
    )
    record_audit_event(
        db,
        request,
        event_type="content.photo_post_unlocked",
        actor_type="user",
        actor_id=account.account_id,
        subject_account_id=creator_id,
        outcome="success",
        metadata={"postId": post_id, "priceKobo": price_kobo},
    )
    db.commit()
    return _post_response(db, post_id, account.account_id)


@router.patch(
    "/posts/{post_id}/visibility",
    response_model=PostResponse,
    dependencies=[Depends(require_csrf)],
)
def update_post_visibility(
    post_id: str,
    body: PostVisibilityUpdateRequest,
    request: Request,
    account: IdentityVerifiedAccount,
    db: DbSession,
) -> PostResponse:
    _require_ready(account)
    result = db.execute(
        text(
            """
            UPDATE member_posts
            SET visibility = :visibility
            WHERE id = :post_id AND author_id = :account_id
              AND (price_kobo IS NULL OR :visibility = 'public')
            """
        ),
        {
            "visibility": body.visibility,
            "post_id": post_id,
            "account_id": account.account_id,
        },
    )
    if not result.rowcount:
        raise ApiException("POST_NOT_FOUND", "This post is unavailable.", 404)
    record_audit_event(
        db,
        request,
        event_type="content.post_visibility_updated",
        actor_type="user",
        actor_id=account.account_id,
        subject_account_id=account.account_id,
        outcome="success",
        metadata={"postId": post_id, "visibility": body.visibility},
    )
    db.commit()
    return _post_response(db, post_id, account.account_id)


@router.post(
    "/posts/{post_id}/like",
    response_model=PostResponse,
    dependencies=[Depends(require_csrf)],
)
def like_post(
    post_id: str,
    request: Request,
    account: IdentityVerifiedAccount,
    db: DbSession,
    settings: SettingsDependency,
) -> PostResponse:
    _require_ready(account)
    post = db.execute(
        text("SELECT author_id, visibility FROM member_posts WHERE id = :post_id"),
        {"post_id": post_id},
    ).mappings().first()
    if post is None or post["visibility"] != "public":
        raise ApiException("POST_NOT_FOUND", "This post is unavailable.", 404)
    if post["author_id"] == account.account_id:
        raise ApiException("SELF_LIKE_NOT_ALLOWED", "You cannot like your own post.", 400)
    _require_visible_post_author(db, account, str(post["author_id"]), settings)
    exists = db.execute(
        text(
            """
            SELECT 1 FROM post_likes
            WHERE post_id = :post_id AND account_id = :account_id
            """
        ),
        {"post_id": post_id, "account_id": account.account_id},
    ).first()
    if exists is None:
        try:
            db.execute(
                text(
                    """
                    INSERT INTO post_likes (post_id, account_id, created_at)
                    VALUES (:post_id, :account_id, :created_at)
                    """
                ),
                {"post_id": post_id, "account_id": account.account_id, "created_at": _now()},
            )
        except IntegrityError:
            db.rollback()
            exists = db.execute(
                text(
                    """
                    SELECT 1 FROM post_likes
                    WHERE post_id = :post_id AND account_id = :account_id
                    """
                ),
                {"post_id": post_id, "account_id": account.account_id},
            ).first()
            if exists is None:
                raise
        else:
            record_audit_event(
                db,
                request,
                event_type="content.post_liked",
                actor_type="user",
                actor_id=account.account_id,
                subject_account_id=str(post["author_id"]),
                outcome="success",
                metadata={"postId": post_id},
            )
    db.commit()
    return _post_response(db, post_id, account.account_id)


@router.delete(
    "/posts/{post_id}/like",
    response_model=PostResponse,
    dependencies=[Depends(require_csrf)],
)
def unlike_post(
    post_id: str,
    request: Request,
    account: IdentityVerifiedAccount,
    db: DbSession,
    settings: SettingsDependency,
) -> PostResponse:
    _require_ready(account)
    post = db.execute(
        text("SELECT author_id, visibility FROM member_posts WHERE id = :post_id"),
        {"post_id": post_id},
    ).mappings().first()
    if post is None or post["visibility"] != "public":
        raise ApiException("POST_NOT_FOUND", "This post is unavailable.", 404)
    _require_visible_post_author(db, account, str(post["author_id"]), settings)
    result = db.execute(
        text(
            """
            DELETE FROM post_likes
            WHERE post_id = :post_id AND account_id = :account_id
            """
        ),
        {"post_id": post_id, "account_id": account.account_id},
    )
    if result.rowcount:
        record_audit_event(
            db,
            request,
            event_type="content.post_unliked",
            actor_type="user",
            actor_id=account.account_id,
            subject_account_id=str(post["author_id"]),
            outcome="success",
            metadata={"postId": post_id},
        )
    db.commit()
    return _post_response(db, post_id, account.account_id)


@router.delete("/posts/{post_id}", status_code=204, dependencies=[Depends(require_csrf)])
def delete_post(
    post_id: str,
    request: Request,
    account: IdentityVerifiedAccount,
    db: DbSession,
) -> None:
    result = db.execute(
        text("DELETE FROM member_posts WHERE id = :post_id AND author_id = :account_id"),
        {"post_id": post_id, "account_id": account.account_id},
    )
    if not result.rowcount:
        raise ApiException("POST_NOT_FOUND", "This post is unavailable.", 404)
    record_audit_event(
        db,
        request,
        event_type="content.post_deleted",
        actor_type="user",
        actor_id=account.account_id,
        subject_account_id=account.account_id,
        outcome="success",
        metadata={"postId": post_id},
    )
    db.commit()


@router.get("/statuses/nearby", response_model=list[StatusResponse])
def list_nearby_statuses(
    request: Request,
    account: IdentityVerifiedAccount,
    db: DbSession,
) -> list[StatusResponse]:
    _require_ready(account)
    viewer = db.execute(
        text("SELECT identity FROM profiles WHERE account_id = :account_id"),
        {"account_id": account.account_id},
    ).mappings().first()
    if viewer is None:
        raise ApiException("NO_PROFILE", "Finish onboarding before viewing statuses.", 404)
    visible_rows = _visible_profile_rows(
        db,
        account.account_id,
        viewer["identity"],
        False,
    )
    visible_ids = [str(row["id"]) for row in visible_rows]
    visible_ids.append(account.account_id)
    rows = db.execute(
        text(
            """
            SELECT s.id, s.author_id, s.media_url, s.media_kind, s.created_at,
                   p.display_name, p.photos
            FROM member_statuses s
            JOIN profiles p ON p.account_id = s.author_id
            WHERE s.author_id IN :visible_ids AND s.expires_at > :now
            ORDER BY s.created_at DESC, s.id
            """
        ).bindparams(bindparam("visible_ids", expanding=True)),
        {"visible_ids": visible_ids, "now": _now()},
    ).mappings()
    result: list[StatusResponse] = []
    for row in rows:
        photos = json.loads(row["photos"]) if isinstance(row["photos"], str) else row["photos"]
        result.append(
            StatusResponse(
                id=str(row["id"]),
                author_id=str(row["author_id"]),
                author_name=row["display_name"],
                author_photo=photos[0] if photos else "",
                media=row["media_url"],
                kind=row["media_kind"],
                created_at=row["created_at"],
            )
        )
    record_audit_event(
        db,
        request,
        event_type="content.nearby_statuses_viewed",
        actor_type="user",
        actor_id=account.account_id,
        subject_account_id=account.account_id,
        outcome="success",
        metadata={"statusCount": len(result)},
    )
    db.commit()
    return result
