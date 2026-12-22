from collections.abc import Iterator

from fastapi import Request
from sqlalchemy.orm import Session

from app.database import get_db


def db_session(request: Request) -> Iterator[Session]:
    for db in get_db(request.app.state.settings):
        db.info["realtime_publisher"] = request.app.state.realtime_publisher
        yield db
