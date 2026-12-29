import json
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.config import Settings
from app.dependencies import db_session
from app.errors import ApiException
from app.routes.auth import IdentityVerifiedAccount, get_app_settings
from app.routes.profiles import _member_profile, _require_discovery_ready, _visible_profile_rows

router = APIRouter(tags=["profile extras"])
DbSession = Annotated[Session, Depends(db_session)]
SettingsDependency = Annotated[Settings, Depends(get_app_settings)]


def _visible_rows(
    account: dict[str, Any],
    db: Session,
    settings: Settings,
    profile_id: str | None = None,
    vip_only: bool = False,
    has_videos: bool = False,
) -> tuple[str, list[dict[str, Any]]]:
    _require_discovery_ready(account)
    viewer = db.execute(
        text(
            """
            SELECT a.gender, p.identity
            FROM profiles p JOIN accounts a ON a.id = p.account_id
            WHERE p.account_id = :account_id
            """
        ),
        {"account_id": account.account_id},
    ).mappings().first()
    if viewer is None:
        raise ApiException("NO_PROFILE", "Finish onboarding before browsing members.", 404)
    return viewer["gender"], _visible_profile_rows(
        db,
        account.account_id,
        viewer["identity"],
        settings.demo_profiles_enabled,
        profile_id=profile_id,
        vip_only=vip_only,
        has_videos=has_videos,
    )


@router.get("/profiles")
def list_vip_profiles(
    account: IdentityVerifiedAccount,
    db: DbSession,
    settings: SettingsDependency,
) -> list[dict[str, Any]]:
    viewer_gender, rows = _visible_rows(account, db, settings, vip_only=True)
    return [
        profile.model_dump(by_alias=True)
        for row in rows
        if (profile := _member_profile(row, None, viewer_gender)).subscription_tier == "vip"
    ]


@router.get("/videos/nearby")
def list_nearby_videos(
    account: IdentityVerifiedAccount,
    db: DbSession,
    settings: SettingsDependency,
) -> list[dict[str, str]]:
    _, rows = _visible_rows(account, db, settings, has_videos=True)
    videos: list[dict[str, str]] = []
    for row in rows:
        profile_videos = json.loads(row["videos"]) if isinstance(row["videos"], str) else row["videos"]
        photos = json.loads(row["photos"]) if isinstance(row["photos"], str) else row["photos"]
        for video in profile_videos or []:
            if video.get("locked"):
                continue
            videos.append(
                {
                    "authorId": str(row["id"]),
                    "authorName": row["display_name"],
                    "authorPhoto": photos[0] if photos else "",
                    "video": video["url"],
                }
            )
    return videos


@router.get("/presence/{author_id}")
def get_member_presence(
    author_id: str,
    account: IdentityVerifiedAccount,
    db: DbSession,
    settings: SettingsDependency,
) -> dict[str, str | bool | None]:
    if author_id == account.account_id:
        _require_discovery_ready(account)
        visible = True
    else:
        _, visible_rows = _visible_rows(account, db, settings, profile_id=author_id)
        visible = bool(visible_rows)
    if not visible:
        raise ApiException("PROFILE_NOT_FOUND", "This member is unavailable.", 404)
    has_status = db.execute(
        text(
            """
            SELECT 1 FROM member_statuses
            WHERE author_id = :author_id AND expires_at > :now
            LIMIT 1
            """
        ),
        {
            "author_id": author_id,
            "now": datetime.now(UTC).replace(tzinfo=None),
        },
    ).first() is not None
    live_stream_id = db.execute(
        text(
            """
            SELECT id FROM live_streams
            WHERE host_account_id = :author_id AND status = 'live'
            ORDER BY started_at DESC LIMIT 1
            """
        ),
        {"author_id": author_id},
    ).scalar_one_or_none()
    return {
        "hasStatus": has_status,
        "isLive": live_stream_id is not None,
        "streamId": str(live_stream_id) if live_stream_id is not None else None,
    }
