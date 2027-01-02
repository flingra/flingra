import re
from collections.abc import Iterator
from functools import lru_cache
from pathlib import Path

from sqlalchemy import Engine, URL, create_engine, make_url, text
from sqlalchemy.engine import Connection
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session, sessionmaker

from app.config import Settings
from app.errors import ServiceUnavailable

MIGRATION_LOCK_WAIT_SECONDS = 300
ADMIN_MFA_COLUMNS = {
    "totp_secret": "VARCHAR(64) NULL",
    "totp_pending_secret": "VARCHAR(64) NULL",
    "totp_enabled": "BOOLEAN NOT NULL DEFAULT FALSE",
}


@lru_cache(maxsize=4)
def _engine_for_url(
    database_url: str,
    pool_size: int,
    max_overflow: int,
    pool_timeout: float,
) -> Engine:
    engine_options: dict[str, object] = {"pool_pre_ping": True}
    url = make_url(database_url)
    if url.get_backend_name() != "sqlite" or url.database not in (None, "", ":memory:"):
        engine_options.update(
            pool_size=pool_size,
            max_overflow=max_overflow,
            pool_timeout=pool_timeout,
        )
    return create_engine(database_url, **engine_options)


@lru_cache(maxsize=4)
def _sessionmaker_for_url(
    database_url: str,
    pool_size: int,
    max_overflow: int,
    pool_timeout: float,
) -> sessionmaker[Session]:
    return sessionmaker(
        bind=_engine_for_url(database_url, pool_size, max_overflow, pool_timeout),
        expire_on_commit=False,
    )


def normalize_database_url(database_url: str) -> str:
    url = make_url(database_url)
    if url.drivername in {"mysql", "mysql+mysqldb"}:
        url = url.set(drivername="mysql+pymysql")

    query = dict(url.query)
    ssl_mode = query.pop("ssl-mode", query.pop("ssl_mode", None))
    if isinstance(ssl_mode, tuple):
        if len(ssl_mode) != 1:
            raise ValueError("MySQL ssl-mode must be specified exactly once")
        ssl_mode = ssl_mode[0]
    for key in tuple(query):
        if key.startswith("ssl-"):
            query[key.replace("-", "_")] = query.pop(key)

    if ssl_mode is not None:
        if not isinstance(ssl_mode, str):
            raise ValueError("MySQL ssl-mode must be a string")
        normalized_mode = ssl_mode.upper()
        if normalized_mode == "DISABLED":
            query["ssl_disabled"] = "true"
        elif normalized_mode == "PREFERRED":
            pass
        elif normalized_mode == "REQUIRED":
            if query.get("ssl_ca"):
                query["ssl_verify_cert"] = "true"
                query["ssl_verify_identity"] = "true"
            else:
                query["ssl_verify_cert"] = "false"
        elif normalized_mode == "VERIFY_CA":
            query["ssl_verify_cert"] = "true"
        elif normalized_mode == "VERIFY_IDENTITY":
            query["ssl_verify_cert"] = "true"
            query["ssl_verify_identity"] = "true"
        else:
            raise ValueError(f"Unsupported MySQL ssl-mode: {ssl_mode}")

    url = url.set(query=query)
    return url.render_as_string(hide_password=False)


def build_database_url(settings: Settings) -> str:
    if settings.database_url:
        return settings.database_url

    db_host = settings.db_host
    db_name = settings.db_name
    db_user = settings.db_user
    db_password = settings.db_password
    required = {
        "host": db_host,
        "database": db_name,
        "username": db_user,
        "password": db_password,
    }
    missing = [key for key, value in required.items() if not value]
    if missing:
        raise ServiceUnavailable(
            "Database is not configured. Set FLINGRA_DATABASE_URL or all "
            "FLINGRA_DB_HOST, FLINGRA_DB_NAME, FLINGRA_DB_USER, and FLINGRA_DB_PASSWORD fields."
        )
    if not db_host or not db_name or not db_user or db_password is None:
        raise ServiceUnavailable("Database connection settings are incomplete.")

    query = {"ssl-mode": settings.db_ssl_mode}
    if settings.db_ssl_ca:
        query["ssl-ca"] = str(settings.db_ssl_ca)
    return URL.create(
        "mysql+pymysql",
        username=db_user,
        password=db_password.get_secret_value(),
        host=db_host,
        port=settings.db_port,
        database=db_name,
        query=query,
    ).render_as_string(hide_password=False)


def get_engine(settings: Settings) -> Engine:
    return _engine_for_url(
        normalize_database_url(build_database_url(settings)),
        settings.db_pool_size,
        settings.db_max_overflow,
        settings.db_pool_timeout,
    )


def check_database(settings: Settings) -> bool:
    try:
        with get_engine(settings).connect() as connection:
            connection.execute(text("SELECT 1"))
        return True
    except ServiceUnavailable:
        raise
    except SQLAlchemyError as exc:
        raise ServiceUnavailable("Database is unavailable.") from exc


def get_db(settings: Settings) -> Iterator[Session]:
    database_url = normalize_database_url(build_database_url(settings))
    session_factory = _sessionmaker_for_url(
        database_url,
        settings.db_pool_size,
        settings.db_max_overflow,
        settings.db_pool_timeout,
    )
    with session_factory() as session:
        yield session


def run_migrations(engine: Engine, migrations_dir: str) -> list[str]:
    migration_path = Path(migrations_dir)
    files = sorted(migration_path.glob("[0-9][0-9][0-9][0-9][0-9][0-9]_*.sql"))
    if not files:
        raise RuntimeError(f"No migrations found in {migration_path}")

    with engine.connect() as connection:
        if engine.dialect.name == "mysql":
            lock_name = "flingra_schema_migrations"
            acquired = connection.execute(
                text("SELECT GET_LOCK(:lock_name, :timeout_seconds)"),
                {
                    "lock_name": lock_name,
                    "timeout_seconds": MIGRATION_LOCK_WAIT_SECONDS,
                },
            ).scalar_one_or_none()
            connection.commit()
            if acquired == 0:
                raise RuntimeError(
                    "Timed out waiting for the database migration lock after "
                    f"{MIGRATION_LOCK_WAIT_SECONDS} seconds. Another migration may be running."
                )
            if acquired is None:
                raise RuntimeError(
                    "The database did not return a result for the migration lock. "
                    "Verify that MySQL/MariaDB named locks are available."
                )
            if acquired != 1:
                raise RuntimeError(
                    f"Unexpected result while acquiring the database migration lock: {acquired!r}."
                )
            try:
                return _apply_migrations(connection, files)
            finally:
                released = connection.execute(
                    text("SELECT RELEASE_LOCK(:lock_name)"),
                    {"lock_name": lock_name},
                ).scalar_one_or_none()
                connection.commit()
                if released != 1:
                    raise RuntimeError("Could not release the database migration lock.")

        return _apply_migrations(connection, files)


def _apply_migrations(connection: Connection, files: list[Path]) -> list[str]:
    from sqlalchemy import inspect

    with connection.begin():
        connection.exec_driver_sql(
            """
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version VARCHAR(255) NOT NULL PRIMARY KEY,
                applied_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
            """
        )

    with connection.begin():
        applied = set(
            connection.execute(text("SELECT version FROM schema_migrations")).scalars().all()
        )
    existing_tables = set(inspect(connection).get_table_names())
    connection.commit()

    if not applied and "accounts" in existing_tables:
        legacy_tables = {
            "accounts",
            "email_verification_tokens",
            "sessions",
            "password_reset_tokens",
        }
        missing = legacy_tables - existing_tables
        if missing:
            missing_list = ", ".join(sorted(missing))
            raise RuntimeError(
                "Found a partial legacy schema without migration history; "
                f"inspect the database before migrating (missing: {missing_list})."
            )
        baseline = [
            path
            for path in files
            if path.name[:6] in {"000001", "000002", "000003", "000004"}
        ]
        with connection.begin():
            for path in baseline:
                connection.execute(
                    text("INSERT INTO schema_migrations (version) VALUES (:version)"),
                    {"version": path.name},
                )
        applied.update(path.name for path in baseline)

    newly_applied: list[str] = []
    for path in files:
        if path.name in applied:
            continue
        with connection.begin():
            if path.name == "000028_admin_mfa.sql":
                _apply_admin_mfa_migration(connection)
            elif path.name == "000029_chat_interest_approval.sql":
                _apply_chat_interest_approval_migration(connection, path)
            elif path.name == "000030_repair_two_factor_challenges.sql":
                _apply_two_factor_challenge_repair_migration(connection, path)
            elif path.name == "000035_dojah_identity_verification.sql":
                _apply_dojah_identity_verification_migration(connection, path)
            elif path.name == "000037_signed_media_uploads.sql":
                _apply_signed_media_uploads_migration(connection, path)
            elif path.name == "000042_monitored_account_actions.sql":
                _apply_monitored_account_actions_migration(connection, path)
            elif path.name == "000045_social_profile_posts.sql":
                _apply_social_profile_posts_migration(connection, path)
            elif path.name == "000046_meetup_schedules_payout_deductions.sql":
                _apply_meetup_schedules_payout_deductions_migration(connection, path)
            elif path.name == "000047_paid_photo_posts.sql":
                _apply_paid_photo_posts_migration(connection, path)
            elif path.name == "000048_payout_processing_control.sql":
                _apply_payout_processing_control_migration(connection, path)
            else:
                statements = [
                    statement.strip()
                    for statement in path.read_text().split(";")
                    if statement.strip()
                ]
                for statement in statements:
                    connection.exec_driver_sql(statement)
            connection.execute(
                text("INSERT INTO schema_migrations (version) VALUES (:version)"),
                {"version": path.name},
            )
        newly_applied.append(path.name)
    return newly_applied


def _apply_chat_interest_approval_migration(
    connection: Connection, migration_path: Path
) -> None:
    character_set, collation = _get_account_id_character_set_and_collation(connection, "000029")

    migration_sql = migration_path.read_text()
    migration_sql, replacements = re.subn(
        r"VARCHAR\(64\)\s+COLLATE\s+utf8mb4_0900_ai_ci",
        f"VARCHAR(64) CHARACTER SET {character_set} COLLATE {collation}",
        migration_sql,
        flags=re.IGNORECASE,
    )
    if replacements != 2:
        raise RuntimeError(
            "Migration 000029 expected exactly two sender/recipient account ID "
            "column definitions."
        )

    statements = [statement.strip() for statement in migration_sql.split(";") if statement.strip()]
    for statement in statements:
        connection.exec_driver_sql(statement)


def _apply_two_factor_challenge_repair_migration(
    connection: Connection, migration_path: Path
) -> None:
    character_set, collation = _get_account_id_character_set_and_collation(connection, "000030")
    migration_sql = migration_path.read_text()
    migration_sql, replacements = re.subn(
        r"VARCHAR\(64\)\s+COLLATE\s+utf8mb4_0900_ai_ci",
        f"VARCHAR(64) CHARACTER SET {character_set} COLLATE {collation}",
        migration_sql,
        flags=re.IGNORECASE,
    )
    if replacements != 1:
        raise RuntimeError(
            "Migration 000030 expected exactly one account ID column definition."
        )

    statements = [statement.strip() for statement in migration_sql.split(";") if statement.strip()]
    for statement in statements:
        connection.exec_driver_sql(statement)


def _apply_dojah_identity_verification_migration(
    connection: Connection, migration_path: Path
) -> None:
    account_character_set, account_collation = _get_column_character_set_and_collation(
        connection,
        "000035",
        table_name="accounts",
        column_name="id",
        expected_column_type="varchar(64)",
    )
    media_character_set, media_collation = _get_column_character_set_and_collation(
        connection,
        "000035",
        table_name="media_objects",
        column_name="id",
        expected_column_type="char(32)",
    )

    migration_sql = migration_path.read_text()
    migration_sql, account_replacements = re.subn(
        r"VARCHAR\(64\)\s+COLLATE\s+utf8mb4_0900_ai_ci",
        f"VARCHAR(64) CHARACTER SET {account_character_set} COLLATE {account_collation}",
        migration_sql,
        flags=re.IGNORECASE,
    )
    migration_sql, media_replacements = re.subn(
        r"CHAR\(32\)\s+COLLATE\s+utf8mb4_0900_ai_ci",
        f"CHAR(32) CHARACTER SET {media_character_set} COLLATE {media_collation}",
        migration_sql,
        flags=re.IGNORECASE,
    )
    if account_replacements != 1 or media_replacements != 4:
        raise RuntimeError(
            "Migration 000035 expected one account ID and four media ID collation definitions."
        )

    statements = [statement.strip() for statement in migration_sql.split(";") if statement.strip()]
    for statement in statements:
        connection.exec_driver_sql(statement)


def _apply_signed_media_uploads_migration(
    connection: Connection, migration_path: Path
) -> None:
    account_character_set, account_collation = _get_column_character_set_and_collation(
        connection,
        "000037",
        table_name="accounts",
        column_name="id",
        expected_column_type="varchar(64)",
    )
    media_character_set, media_collation = _get_column_character_set_and_collation(
        connection,
        "000037",
        table_name="media_objects",
        column_name="id",
        expected_column_type="char(32)",
    )

    migration_sql = migration_path.read_text()
    migration_sql, account_replacements = re.subn(
        r"VARCHAR\(64\)\s+COLLATE\s+utf8mb4_0900_ai_ci",
        f"VARCHAR(64) CHARACTER SET {account_character_set} COLLATE {account_collation}",
        migration_sql,
        flags=re.IGNORECASE,
    )
    migration_sql, media_replacements = re.subn(
        r"CHAR\(32\)\s+COLLATE\s+utf8mb4_0900_ai_ci",
        f"CHAR(32) CHARACTER SET {media_character_set} COLLATE {media_collation}",
        migration_sql,
        flags=re.IGNORECASE,
    )
    if account_replacements != 1 or media_replacements != 1:
        raise RuntimeError(
            "Migration 000037 expected one account ID and one media ID collation definition."
        )

    statements = [statement.strip() for statement in migration_sql.split(";") if statement.strip()]
    for statement in statements:
        connection.exec_driver_sql(statement)


def _apply_monitored_account_actions_migration(
    connection: Connection, migration_path: Path
) -> None:
    account_character_set, account_collation = _get_column_character_set_and_collation(
        connection,
        "000042",
        table_name="accounts",
        column_name="id",
        expected_column_type="varchar(64)",
    )
    admin_character_set, admin_collation = _get_column_character_set_and_collation(
        connection,
        "000042",
        table_name="admin_users",
        column_name="id",
        expected_column_type="char(32)",
    )

    migration_sql = migration_path.read_text()
    migration_sql, account_replacements = re.subn(
        r"VARCHAR\(64\)\s+COLLATE\s+utf8mb4_0900_ai_ci",
        f"VARCHAR(64) CHARACTER SET {account_character_set} COLLATE {account_collation}",
        migration_sql,
        flags=re.IGNORECASE,
    )
    migration_sql, admin_replacements = re.subn(
        r"CHAR\(32\)\s+NOT\s+NULL",
        f"CHAR(32) CHARACTER SET {admin_character_set} COLLATE {admin_collation} NOT NULL",
        migration_sql,
        flags=re.IGNORECASE,
    )
    if account_replacements != 1 or admin_replacements != 1:
        raise RuntimeError(
            "Migration 000042 expected one account ID and one admin ID column definition."
        )

    statements = [statement.strip() for statement in migration_sql.split(";") if statement.strip()]
    for statement in statements:
        connection.exec_driver_sql(statement)


def _apply_social_profile_posts_migration(
    connection: Connection, migration_path: Path
) -> None:
    from sqlalchemy import inspect

    account_character_set, account_collation = _get_account_id_character_set_and_collation(
        connection, "000045"
    )
    migration_sql, replacements = re.subn(
        r"VARCHAR\(64\)(?:\s+COLLATE\s+[A-Za-z0-9_]+)?\s+NOT\s+NULL",
        f"VARCHAR(64) CHARACTER SET {account_character_set} "
        f"COLLATE {account_collation} NOT NULL",
        migration_path.read_text(),
        flags=re.IGNORECASE,
    )
    if replacements != 1:
        raise RuntimeError(
            "Migration 000045 expected exactly one post-likes account ID column."
        )

    statements = [
        statement.strip() for statement in migration_sql.split(";") if statement.strip()
    ]
    if len(statements) != 2:
        raise RuntimeError("Migration 000045 expected exactly two SQL statements.")

    inspector = inspect(connection)
    member_post_columns = {
        column["name"] for column in inspector.get_columns("member_posts")
    }
    post_likes_exists = inspector.has_table("post_likes")
    for statement in statements:
        normalized_statement = statement.lstrip().upper()
        if normalized_statement.startswith("ALTER TABLE MEMBER_POSTS"):
            if "visibility" in member_post_columns:
                continue
        elif normalized_statement.startswith("CREATE TABLE POST_LIKES"):
            if post_likes_exists:
                continue
        connection.exec_driver_sql(statement)


def _apply_meetup_schedules_payout_deductions_migration(
    connection: Connection, migration_path: Path
) -> None:
    account_character_set, account_collation = _get_column_character_set_and_collation(
        connection,
        "000046",
        table_name="accounts",
        column_name="id",
        expected_column_type="varchar(64)",
    )
    admin_character_set, admin_collation = _get_column_character_set_and_collation(
        connection,
        "000046",
        table_name="admin_users",
        column_name="id",
        expected_column_type="char(32)",
    )

    migration_sql, account_replacements = re.subn(
        r"VARCHAR\(64\)\s+COLLATE\s+utf8mb4_0900_ai_ci",
        f"VARCHAR(64) CHARACTER SET {account_character_set} COLLATE {account_collation}",
        migration_path.read_text(),
        flags=re.IGNORECASE,
    )
    migration_sql, admin_replacements = re.subn(
        r"updated_by_admin_id\s+CHAR\(32\)\s+NULL",
        f"updated_by_admin_id CHAR(32) CHARACTER SET {admin_character_set} "
        f"COLLATE {admin_collation} NULL",
        migration_sql,
        flags=re.IGNORECASE,
    )
    if account_replacements != 2 or admin_replacements != 1:
        raise RuntimeError(
            "Migration 000046 expected two account IDs and one admin ID collation definition."
        )

    statements = [statement.strip() for statement in migration_sql.split(";") if statement.strip()]
    for statement in statements:
        connection.exec_driver_sql(statement)


def _apply_paid_photo_posts_migration(
    connection: Connection, migration_path: Path
) -> None:
    from sqlalchemy import inspect

    account_character_set, account_collation = _get_column_character_set_and_collation(
        connection,
        "000047",
        table_name="accounts",
        column_name="id",
        expected_column_type="varchar(64)",
    )
    post_character_set, post_collation = _get_column_character_set_and_collation(
        connection,
        "000047",
        table_name="member_posts",
        column_name="id",
        expected_column_type="char(32)",
    )
    admin_character_set, admin_collation = _get_column_character_set_and_collation(
        connection,
        "000047",
        table_name="admin_users",
        column_name="id",
        expected_column_type="char(32)",
    )

    migration_sql = migration_path.read_text()
    migration_sql, account_replacements = re.subn(
        r"(buyer_id|creator_id)\s+VARCHAR\(64\)\s+COLLATE\s+utf8mb4_0900_ai_ci",
        lambda match: (
            f"{match.group(1)} VARCHAR(64) CHARACTER SET "
            f"{account_character_set} COLLATE {account_collation}"
        ),
        migration_sql,
        flags=re.IGNORECASE,
    )
    migration_sql, post_replacements = re.subn(
        r"post_id\s+CHAR\(32\)\s+COLLATE\s+utf8mb4_0900_ai_ci",
        f"post_id CHAR(32) CHARACTER SET {post_character_set} COLLATE {post_collation}",
        migration_sql,
        flags=re.IGNORECASE,
    )
    migration_sql, admin_replacements = re.subn(
        r"updated_by_admin_id\s+CHAR\(32\)\s+COLLATE\s+utf8mb4_0900_ai_ci",
        f"updated_by_admin_id CHAR(32) CHARACTER SET {admin_character_set} "
        f"COLLATE {admin_collation}",
        migration_sql,
        flags=re.IGNORECASE,
    )
    if account_replacements != 2 or post_replacements != 1 or admin_replacements != 1:
        raise RuntimeError(
            "Migration 000047 expected two account IDs, one post ID, and one admin ID collation definition."
        )

    member_post_columns = {
        column["name"] for column in inspect(connection).get_columns("member_posts")
    }
    statements = [statement.strip() for statement in migration_sql.split(";") if statement.strip()]
    for statement in statements:
        if statement.lstrip().upper().startswith("ALTER TABLE MEMBER_POSTS"):
            if "price_kobo" in member_post_columns:
                continue
        connection.exec_driver_sql(statement)


def _apply_payout_processing_control_migration(
    connection: Connection, migration_path: Path
) -> None:
    admin_character_set, admin_collation = _get_column_character_set_and_collation(
        connection,
        "000048",
        table_name="admin_users",
        column_name="id",
        expected_column_type="char(32)",
    )

    migration_sql = migration_path.read_text()
    migration_sql, admin_replacements = re.subn(
        r"updated_by_admin_id\s+CHAR\(32\)\s+NULL",
        f"updated_by_admin_id CHAR(32) CHARACTER SET {admin_character_set} "
        f"COLLATE {admin_collation} NULL",
        migration_sql,
        flags=re.IGNORECASE,
    )
    migration_sql, table_replacements = re.subn(
        r"DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci",
        f"DEFAULT CHARSET={admin_character_set} COLLATE={admin_collation}",
        migration_sql,
        count=1,
        flags=re.IGNORECASE,
    )
    if admin_replacements != 1 or table_replacements != 1:
        raise RuntimeError(
            "Migration 000048 expected one admin ID and one payout control table collation definition."
        )

    statements = [statement.strip() for statement in migration_sql.split(";") if statement.strip()]
    for statement in statements:
        connection.exec_driver_sql(statement)


def _get_account_id_character_set_and_collation(
    connection: Connection, migration_version: str
) -> tuple[str, str]:
    return _get_column_character_set_and_collation(
        connection,
        migration_version,
        table_name="accounts",
        column_name="id",
        expected_column_type="varchar(64)",
    )


def _get_column_character_set_and_collation(
    connection: Connection,
    migration_version: str,
    *,
    table_name: str,
    column_name: str,
    expected_column_type: str,
) -> tuple[str, str]:
    column = connection.execute(
        text(
            """
            SELECT
                COLUMN_TYPE AS column_type,
                CHARACTER_SET_NAME AS character_set,
                COLLATION_NAME AS collation
            FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
                AND TABLE_NAME = :table_name
                AND COLUMN_NAME = :column_name
            """
        ),
        {"table_name": table_name, "column_name": column_name},
    ).mappings().one_or_none()
    if column is None or str(column["column_type"]).lower() != expected_column_type:
        raise RuntimeError(
            f"Migration {migration_version} requires {table_name}.{column_name} to be "
            f"{expected_column_type.upper()} with a character set and collation."
        )

    character_set = column["character_set"]
    collation = column["collation"]
    if not isinstance(character_set, str) or not isinstance(collation, str):
        raise RuntimeError(
            f"Migration {migration_version} could not determine the character set and collation "
            "of accounts.id."
        )
    if not re.fullmatch(r"[A-Za-z0-9_]+", character_set) or not re.fullmatch(
        r"[A-Za-z0-9_]+", collation
    ):
        raise RuntimeError(
            f"Migration {migration_version} found an invalid character set or collation for "
            "accounts.id."
        )
    return character_set, collation


def _apply_admin_mfa_migration(connection: Connection) -> None:
    from sqlalchemy import inspect

    existing_columns = {
        column["name"] for column in inspect(connection).get_columns("admin_users")
    }
    for column_name, definition in ADMIN_MFA_COLUMNS.items():
        if column_name not in existing_columns:
            connection.exec_driver_sql(
                f"ALTER TABLE admin_users ADD COLUMN {column_name} {definition}"
            )
