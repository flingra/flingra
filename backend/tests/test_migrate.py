from pathlib import Path
from unittest.mock import MagicMock

import hashlib

import pytest
from sqlalchemy import create_engine, inspect
from sqlalchemy.exc import DBAPIError

from app.database import (
    MIGRATION_LOCK_WAIT_SECONDS,
    _apply_admin_mfa_migration,
    _apply_chat_interest_approval_migration,
    _apply_dojah_identity_verification_migration,
    _apply_monitored_account_actions_migration,
    _apply_meetup_schedules_payout_deductions_migration,
    _apply_paid_photo_posts_migration,
    _apply_payout_processing_control_migration,
    _apply_signed_media_uploads_migration,
    _apply_social_profile_posts_migration,
    _apply_two_factor_challenge_repair_migration,
    run_migrations,
)
from app.migrate import is_database_permission_error


def test_payout_processing_migration_uses_admin_id_collation() -> None:
    connection = MagicMock()
    connection.execute.return_value.mappings.return_value.one_or_none.return_value = {
        "column_type": "char(32)",
        "character_set": "utf8mb4",
        "collation": "utf8mb4_unicode_ci",
    }
    migration_path = (
        Path(__file__).resolve().parents[1]
        / "internal"
        / "migrate"
        / "migrations"
        / "000048_payout_processing_control.sql"
    )

    _apply_payout_processing_control_migration(connection, migration_path)

    create_control_sql = connection.exec_driver_sql.call_args_list[0].args[0]
    assert "COLLATE=utf8mb4_0900_ai_ci" not in create_control_sql
    assert "COLLATE=utf8mb4_unicode_ci" in create_control_sql
    assert (
        "updated_by_admin_id CHAR(32) CHARACTER SET utf8mb4 "
        "COLLATE utf8mb4_unicode_ci NULL"
    ) in create_control_sql
    assert connection.exec_driver_sql.call_count == 3


@pytest.mark.parametrize(
    ("lock_result", "message"),
    [
        (0, "Timed out waiting for the database migration lock"),
        (None, "The database did not return a result for the migration lock"),
    ],
)
def test_mysql_migration_lock_failure_is_diagnostic(
    tmp_path, lock_result: int | None, message: str
) -> None:
    (tmp_path / "000001_test.sql").write_text("SELECT 1")
    connection = MagicMock()
    connection.execute.return_value.scalar_one_or_none.return_value = lock_result
    engine = MagicMock()
    engine.dialect.name = "mysql"
    engine.connect.return_value.__enter__.return_value = connection

    with pytest.raises(RuntimeError, match=message):
        run_migrations(engine, str(tmp_path))


def test_meetup_completion_migration_adds_confirmation_columns_and_index() -> None:
    engine = create_engine("sqlite://")
    migration_path = (
        Path(__file__).resolve().parents[1]
        / "internal"
        / "migrate"
        / "migrations"
        / "000048_meetup_completion_confirmations.sql"
    )
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "CREATE TABLE meetup_payments (id TEXT PRIMARY KEY, status TEXT NOT NULL)"
        )
        for statement in migration_path.read_text().split(";"):
            if statement.strip():
                connection.exec_driver_sql(statement)
        column_names = {
            column["name"] for column in inspect(connection).get_columns("meetup_payments")
        }
        index_names = {
            index["name"] for index in inspect(connection).get_indexes("meetup_payments")
        }

    assert "payer_confirmed_at" in column_names
    assert "recipient_confirmed_at" in column_names
    assert "ix_meetup_payments_confirmation_release" in index_names
    engine.dispose()


def test_admin_mfa_migration_adds_only_missing_columns(tmp_path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'admin-mfa.db'}")
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "CREATE TABLE admin_users (id TEXT PRIMARY KEY, totp_secret VARCHAR(64) NULL)"
        )
        _apply_admin_mfa_migration(connection)

    columns = {column["name"] for column in inspect(engine).get_columns("admin_users")}
    assert {"totp_secret", "totp_pending_secret", "totp_enabled"} <= columns
    engine.dispose()


@pytest.mark.parametrize(
    ("character_set", "collation"),
    [
        ("utf8mb4", "utf8mb4_0900_ai_ci"),
        ("utf8mb4", "utf8mb4_unicode_ci"),
    ],
)
def test_chat_interest_migration_matches_accounts_id_collation(
    character_set: str, collation: str
) -> None:
    connection = MagicMock()
    connection.execute.return_value.mappings.return_value.one_or_none.return_value = {
        "column_type": "varchar(64)",
        "character_set": character_set,
        "collation": collation,
    }
    migration_path = (
        Path(__file__).resolve().parents[1]
        / "internal"
        / "migrate"
        / "migrations"
        / "000029_chat_interest_approval.sql"
    )

    _apply_chat_interest_approval_migration(connection, migration_path)

    create_table_sql = connection.exec_driver_sql.call_args_list[0].args[0]
    assert create_table_sql.count(
        f"CHARACTER SET {character_set} COLLATE {collation}"
    ) == 2
    assert len(connection.exec_driver_sql.call_args_list) == 2


def test_chat_interest_migration_rejects_unsafe_collation() -> None:
    connection = MagicMock()
    connection.execute.return_value.mappings.return_value.one_or_none.return_value = {
        "column_type": "varchar(64)",
        "character_set": "utf8mb4",
        "collation": "utf8mb4_unicode_ci; DROP TABLE accounts",
    }
    migration_path = (
        Path(__file__).resolve().parents[1]
        / "internal"
        / "migrate"
        / "migrations"
        / "000029_chat_interest_approval.sql"
    )

    with pytest.raises(RuntimeError, match="invalid character set or collation"):
        _apply_chat_interest_approval_migration(connection, migration_path)

    connection.exec_driver_sql.assert_not_called()


def test_two_factor_challenge_repair_migration_creates_missing_table() -> None:
    connection = MagicMock()
    connection.execute.return_value.mappings.return_value.one_or_none.return_value = {
        "column_type": "varchar(64)",
        "character_set": "utf8mb4",
        "collation": "utf8mb4_unicode_ci",
    }
    migration_path = (
        Path(__file__).resolve().parents[1]
        / "internal"
        / "migrate"
        / "migrations"
        / "000030_repair_two_factor_challenges.sql"
    )

    _apply_two_factor_challenge_repair_migration(connection, migration_path)

    create_table_sql = connection.exec_driver_sql.call_args_list[0].args[0]
    assert "CREATE TABLE IF NOT EXISTS two_factor_challenges" in create_table_sql
    assert "CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci" in create_table_sql
    assert len(connection.exec_driver_sql.call_args_list) == 3


def test_dojah_migration_matches_account_and_media_id_collations() -> None:
    connection = MagicMock()
    column_results = [
        {
            "column_type": "varchar(64)",
            "character_set": "utf8mb4",
            "collation": "utf8mb4_unicode_ci",
        },
        {
            "column_type": "char(32)",
            "character_set": "utf8mb4",
            "collation": "utf8mb4_general_ci",
        },
    ]
    execute_results = []
    for result in column_results:
        query_result = MagicMock()
        query_result.mappings.return_value.one_or_none.return_value = result
        execute_results.append(query_result)
    connection.execute.side_effect = execute_results
    migration_path = (
        Path(__file__).resolve().parents[1]
        / "internal"
        / "migrate"
        / "migrations"
        / "000035_dojah_identity_verification.sql"
    )

    _apply_dojah_identity_verification_migration(connection, migration_path)

    create_table_sql = connection.exec_driver_sql.call_args_list[1].args[0]
    assert "VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci" in create_table_sql
    assert create_table_sql.count(
        "CHAR(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci"
    ) == 4
    assert "utf8mb4_0900_ai_ci" not in create_table_sql
    assert len(connection.exec_driver_sql.call_args_list) == 2


def test_signed_media_upload_migration_matches_account_and_media_collations() -> None:
    connection = MagicMock()
    column_results = [
        {
            "column_type": "varchar(64)",
            "character_set": "utf8mb4",
            "collation": "utf8mb4_unicode_ci",
        },
        {
            "column_type": "char(32)",
            "character_set": "utf8mb4",
            "collation": "utf8mb4_general_ci",
        },
    ]
    execute_results = []
    for result in column_results:
        query_result = MagicMock()
        query_result.mappings.return_value.one_or_none.return_value = result
        execute_results.append(query_result)
    connection.execute.side_effect = execute_results
    migration_path = (
        Path(__file__).resolve().parents[1]
        / "internal"
        / "migrate"
        / "migrations"
        / "000037_signed_media_uploads.sql"
    )

    _apply_signed_media_uploads_migration(connection, migration_path)

    create_table_sql = connection.exec_driver_sql.call_args_list[1].args[0]
    assert "VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci" in create_table_sql
    assert "CHAR(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci" in create_table_sql
    assert "utf8mb4_0900_ai_ci" not in create_table_sql
    assert len(connection.exec_driver_sql.call_args_list) == 2


def test_monitored_account_migration_matches_parent_id_collations() -> None:
    connection = MagicMock()
    column_results = [
        {
            "column_type": "varchar(64)",
            "character_set": "utf8mb4",
            "collation": "utf8mb4_unicode_ci",
        },
        {
            "column_type": "char(32)",
            "character_set": "utf8mb4",
            "collation": "utf8mb4_general_ci",
        },
    ]
    execute_results = []
    for result in column_results:
        query_result = MagicMock()
        query_result.mappings.return_value.one_or_none.return_value = result
        execute_results.append(query_result)
    connection.execute.side_effect = execute_results
    migration_path = (
        Path(__file__).resolve().parents[1]
        / "internal"
        / "migrate"
        / "migrations"
        / "000042_monitored_account_actions.sql"
    )

    _apply_monitored_account_actions_migration(connection, migration_path)

    create_table_sql = connection.exec_driver_sql.call_args.args[0]
    assert (
        "VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
        in create_table_sql
    )
    assert (
        "CHAR(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci NOT NULL"
        in create_table_sql
    )
    assert "VARCHAR(64) COLLATE utf8mb4_0900_ai_ci" not in create_table_sql
    connection.exec_driver_sql.assert_called_once()


def test_meetup_schedules_migration_matches_account_and_admin_collations() -> None:
    connection = MagicMock()
    column_results = [
        {
            "column_type": "varchar(64)",
            "character_set": "utf8mb4",
            "collation": "utf8mb4_unicode_ci",
        },
        {
            "column_type": "char(32)",
            "character_set": "utf8mb4",
            "collation": "utf8mb4_general_ci",
        },
    ]
    execute_results = []
    for result in column_results:
        query_result = MagicMock()
        query_result.mappings.return_value.one_or_none.return_value = result
        execute_results.append(query_result)
    connection.execute.side_effect = execute_results
    migration_path = (
        Path(__file__).resolve().parents[1]
        / "internal"
        / "migrate"
        / "migrations"
        / "000046_meetup_schedules_payout_deductions.sql"
    )

    _apply_meetup_schedules_payout_deductions_migration(connection, migration_path)

    schedule_table_sql = connection.exec_driver_sql.call_args_list[0].args[0]
    payout_settings_sql = connection.exec_driver_sql.call_args_list[2].args[0]
    assert schedule_table_sql.count(
        "CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
    ) == 2
    assert (
        "updated_by_admin_id CHAR(32) CHARACTER SET utf8mb4 "
        "COLLATE utf8mb4_general_ci NULL"
    ) in payout_settings_sql
    assert "utf8mb4_0900_ai_ci" not in schedule_table_sql
    assert len(connection.exec_driver_sql.call_args_list) == 7


def test_paid_photo_posts_migration_uses_parent_collations_and_resumes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    connection = MagicMock()
    column_results = [
        {
            "column_type": "varchar(64)",
            "character_set": "utf8mb4",
            "collation": "utf8mb4_unicode_ci",
        },
        {
            "column_type": "char(32)",
            "character_set": "utf8mb4",
            "collation": "utf8mb4_general_ci",
        },
        {
            "column_type": "char(32)",
            "character_set": "utf8mb4",
            "collation": "utf8mb4_unicode_ci",
        },
    ]
    execute_results = []
    for result in column_results:
        query_result = MagicMock()
        query_result.mappings.return_value.one_or_none.return_value = result
        execute_results.append(query_result)
    connection.execute.side_effect = execute_results
    inspector = MagicMock()
    inspector.get_columns.return_value = [{"name": "id"}, {"name": "price_kobo"}]
    monkeypatch.setattr("sqlalchemy.inspect", lambda _: inspector)
    migration_path = (
        Path(__file__).resolve().parents[1]
        / "internal"
        / "migrate"
        / "migrations"
        / "000047_paid_photo_posts.sql"
    )

    _apply_paid_photo_posts_migration(connection, migration_path)

    config_sql = connection.exec_driver_sql.call_args_list[0].args[0]
    unlock_sql = connection.exec_driver_sql.call_args_list[2].args[0]
    assert "updated_by_admin_id CHAR(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci" in config_sql
    assert "post_id CHAR(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci" in unlock_sql
    assert unlock_sql.count(
        "CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
    ) == 2
    assert "utf8mb4_0900_ai_ci" not in unlock_sql
    assert len(connection.exec_driver_sql.call_args_list) == 3


def test_social_profile_posts_migration_resumes_after_partial_apply(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    connection = MagicMock()
    inspector = MagicMock()
    inspector.get_columns.return_value = [{"name": "id"}, {"name": "visibility"}]
    inspector.has_table.return_value = False
    monkeypatch.setattr("sqlalchemy.inspect", lambda _: inspector)
    monkeypatch.setattr(
        "app.database._get_account_id_character_set_and_collation",
        lambda _connection, _migration_version: ("utf8mb4", "utf8mb4_unicode_ci"),
    )
    migration_path = (
        Path(__file__).resolve().parents[1]
        / "internal"
        / "migrate"
        / "migrations"
        / "000045_social_profile_posts.sql"
    )

    _apply_social_profile_posts_migration(connection, migration_path)

    connection.exec_driver_sql.assert_called_once()
    create_table_sql = connection.exec_driver_sql.call_args.args[0]
    assert "CREATE TABLE post_likes" in create_table_sql
    assert (
        "VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL"
        in create_table_sql
    )
    assert "ADD COLUMN visibility" not in create_table_sql


def test_mysql_create_denied_is_identified_as_permission_error() -> None:
    error = DBAPIError("statement", {}, Exception(1142, "CREATE command denied"), False)

    assert is_database_permission_error(error)


def test_unrelated_database_error_is_not_misreported_as_permission_error() -> None:
    error = DBAPIError("statement", {}, Exception(2003, "connection refused"), False)

    assert not is_database_permission_error(error)


def test_live_location_migration_adds_private_live_location_columns(tmp_path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'migration.db'}")
    migration_file = (
        Path(__file__).resolve().parents[1]
        / "internal"
        / "migrate"
        / "migrations"
        / "000013_live_location_sharing.sql"
    )
    with engine.begin() as connection:
        connection.exec_driver_sql("CREATE TABLE profiles (account_id TEXT PRIMARY KEY)")
        for statement in migration_file.read_text().split(";"):
            if statement.strip():
                connection.exec_driver_sql(statement)
    assert {"live_latitude", "live_longitude", "location_shared_at"} <= {
        column["name"] for column in inspect(engine).get_columns("profiles")
    }
    engine.dispose()


def test_map_visibility_migration_adds_opt_in_and_coordinate_lookup_indexes(tmp_path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'map-visibility.db'}")
    migration_file = (
        Path(__file__).resolve().parents[1]
        / "internal"
        / "migrate"
        / "migrations"
        / "000039_discovery_map_visibility.sql"
    )
    with engine.begin() as connection:
        connection.exec_driver_sql(
            """
            CREATE TABLE profiles (
                account_id TEXT PRIMARY KEY,
                latitude DECIMAL(9, 6),
                longitude DECIMAL(9, 6),
                live_latitude DECIMAL(9, 6),
                live_longitude DECIMAL(9, 6),
                location_shared_at DATETIME
            )
            """
        )
        for statement in migration_file.read_text().split(";"):
            if statement.strip():
                connection.exec_driver_sql(statement)
        connection.exec_driver_sql("INSERT INTO profiles (account_id) VALUES ('legacy')")

    columns = {column["name"] for column in inspect(engine).get_columns("profiles")}
    indexes = {index["name"] for index in inspect(engine).get_indexes("profiles")}
    with engine.connect() as connection:
        assert connection.exec_driver_sql(
            "SELECT show_on_map FROM profiles WHERE account_id = 'legacy'"
        ).scalar_one() == 0
    assert "show_on_map" in columns
    assert {
        "ix_profiles_map_saved_location",
        "ix_profiles_map_live_location",
    } <= indexes
    engine.dispose()


def test_completed_onboarding_migration_activates_only_eligible_accounts(tmp_path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'onboarding-state.db'}")
    migration_file = (
        Path(__file__).resolve().parents[1]
        / "internal"
        / "migrate"
        / "migrations"
        / "000031_activate_completed_onboarding_accounts.sql"
    )
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "CREATE TABLE accounts (id TEXT PRIMARY KEY, account_state TEXT, email_verified BOOLEAN)"
        )
        connection.exec_driver_sql(
            "CREATE TABLE profiles (account_id TEXT PRIMARY KEY, onboarding_complete BOOLEAN)"
        )
        connection.exec_driver_sql(
            """
            INSERT INTO accounts (id, account_state, email_verified) VALUES
                ('completed', 'needs-onboarding', TRUE),
                ('incomplete', 'needs-onboarding', TRUE),
                ('suspended', 'suspended', TRUE),
                ('unverified', 'needs-onboarding', FALSE)
            """
        )
        connection.exec_driver_sql(
            """
            INSERT INTO profiles (account_id, onboarding_complete) VALUES
                ('completed', TRUE),
                ('incomplete', FALSE),
                ('suspended', TRUE),
                ('unverified', TRUE)
            """
        )
        for statement in migration_file.read_text().split(";"):
            if statement.strip():
                connection.exec_driver_sql(statement)
        statuses = dict(
            connection.exec_driver_sql(
                "SELECT id, account_state FROM accounts"
            ).all()
        )

    assert statuses == {
        "completed": "active",
        "incomplete": "needs-onboarding",
        "suspended": "suspended",
        "unverified": "needs-onboarding",
    }
    engine.dispose()


def test_username_migration_backfills_unique_handles(tmp_path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'usernames.db'}")
    migration_file = (
        Path(__file__).resolve().parents[1]
        / "internal"
        / "migrate"
        / "migrations"
        / "000032_add_usernames_and_name_cooldowns.sql"
    )
    with engine.begin() as connection:
        connection.exec_driver_sql("CREATE TABLE profiles (account_id TEXT PRIMARY KEY)")
        connection.exec_driver_sql(
            "INSERT INTO profiles (account_id) VALUES ('account-one'), ('account-two')"
        )
        connection.connection.create_function(
            "CONCAT", -1, lambda *parts: "".join(str(part) for part in parts)
        )
        connection.connection.create_function(
            "SHA2",
            2,
            lambda value, bits: hashlib.sha256(str(value).encode()).hexdigest()
            if bits == 256
            else None,
        )
        for statement in migration_file.read_text().split(";"):
            if statement.strip():
                connection.exec_driver_sql(statement)
        usernames = dict(
            connection.exec_driver_sql("SELECT account_id, username FROM profiles").all()
        )

    assert usernames == {
        account_id: f"u{hashlib.sha256(account_id.encode()).hexdigest()[:29]}"
        for account_id in ("account-one", "account-two")
    }
    assert all(len(username) == 30 for username in usernames.values())
    indexes = {index["name"] for index in inspect(engine).get_indexes("profiles")}
    assert "uq_profiles_username" in indexes
    engine.dispose()
