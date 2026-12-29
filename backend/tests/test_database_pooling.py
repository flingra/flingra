import pytest
from pydantic import ValidationError

from app.config import Settings
from app.database import _engine_for_url, get_engine


@pytest.mark.parametrize(
    ("setting", "value"),
    [
        ("db_pool_size", 0),
        ("db_pool_size", 51),
        ("db_max_overflow", -1),
        ("db_max_overflow", 51),
        ("db_pool_timeout", 0),
        ("db_pool_timeout", 301),
    ],
)
def test_database_pool_settings_are_validated(setting: str, value: int) -> None:
    with pytest.raises(ValidationError):
        Settings(_env_file=None, **{setting: value})


def test_engine_cache_respects_pool_configuration() -> None:
    _engine_for_url.cache_clear()
    url = "mysql+pymysql://pool-test:pool-test@localhost/flingra"
    settings = Settings(
        _env_file=None,
        database_url=url,
        db_pool_size=7,
        db_max_overflow=3,
        db_pool_timeout=12.5,
    )
    other_pool = Settings(
        _env_file=None,
        database_url=url,
        db_pool_size=2,
        db_max_overflow=1,
        db_pool_timeout=4,
    )

    first = get_engine(settings)
    assert get_engine(settings) is first
    second = get_engine(other_pool)

    try:
        assert second is not first
        assert first.pool.size() == 7
        assert first.pool._max_overflow == 3
        assert first.pool._timeout == 12.5
        assert second.pool.size() == 2
        assert second.pool._max_overflow == 1
        assert second.pool._timeout == 4
    finally:
        first.dispose()
        second.dispose()
        _engine_for_url.cache_clear()
