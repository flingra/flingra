from typing import Any

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.errors import ServiceUnavailable


def get_payout_processing_control(db: Session, *, lock: bool = False) -> dict[str, Any]:
    suffix = " FOR UPDATE" if lock and db.get_bind().dialect.name != "sqlite" else ""
    row = db.execute(
        text(
            """
            SELECT enabled, reason, updated_by_admin_id, updated_at
            FROM payout_processing_control
            WHERE id = 1
            """
            + suffix
        )
    ).mappings().first()
    if row is None:
        raise ServiceUnavailable("Payout processing control is not configured.")
    return dict(row)


def payout_processing_enabled(db: Session, *, lock: bool = False) -> bool:
    return bool(get_payout_processing_control(db, lock=lock)["enabled"])
