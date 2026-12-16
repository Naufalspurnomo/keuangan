from __future__ import annotations

import hashlib
from pathlib import Path

import pytest

from services.financial_schema import (
    APPLICATION_SCHEMA_MAX,
    APPLICATION_SCHEMA_MIN,
    FinancialSchemaError,
    Migration,
    apply_financial_migrations,
    load_financial_migrations,
    load_production_bootstrap_migrations,
    verify_financial_schema,
)


ROOT = Path(__file__).parents[1]


def test_canonical_migrations_are_versioned_additive_and_checksums_are_stable():
    migrations = load_financial_migrations(ROOT / "dashboard_api" / "migrations")

    assert [migration.version for migration in migrations] == list(range(9, 36))
    assert all(migration.sha256 == hashlib.sha256(migration.sql.encode()).hexdigest() for migration in migrations)
    combined = "\n".join(migration.sql for migration in migrations).lower()
    assert "opening_balances" in combined
    assert "interwallet_debt_events_effective_type_check" in combined
    assert "event_type in ('correction', 'reversal')" in combined
    assert "balance_adjustments" in combined
    assert "financial_transactions" in combined
    assert "interwallet_debts" in combined
    assert "financial_export_outbox" in combined
    assert "financial_migration_manifest" in combined
    assert "cannot be mutated or hard deleted" in combined
    assert "corrects_event_id" in combined
    assert "interwallet debts cannot be mutated or hard deleted" in combined
    assert "create constraint trigger trg_financial_transaction_balanced" in combined
    assert "create constraint trigger trg_financial_postings_balanced" in combined
    assert "create extension" not in combined
    for canonical_id in (
        "34d6db17-e205-5dfa-a3b8-90f0e0a3ec6b",
        "c23a1506-50d2-55a9-9469-8744b18fd85b",
        "07743a6c-1ad0-5c00-9d96-0beaee4b8e01",
        "d3261754-6ee5-5d37-b0e2-79614da60abb",
        "9f91cd70-58b6-52c8-aeaa-55ebf3006d13",
        "0e21a9d9-4bda-5cb2-965b-bc2202e981ce",
        "253cd0fa-9f33-5051-821a-e1e4fd650472",
    ):
        assert canonical_id in combined
    assert "on conflict (id) do update" in combined
    compact_sql = " ".join(combined.split())
    assert "add column if not exists source_block" in compact_sql
    assert (
        "source_tab, source_block, source_row, legacy_source_key"
        in compact_sql
    )
    assert "add column if not exists export_ordinal" in compact_sql
    assert "idx_financial_export_outbox_stale_claim" in compact_sql
    assert "protect_financial_export_identity" in compact_sql
    assert "canonical_project_identity_mappings" in compact_sql
    assert "financial_command_quarantine" in compact_sql
    assert "owner_approved" in compact_sql
    assert "command_sha256" in compact_sql
    assert "finance_authority_state" in compact_sql
    assert "finance authority cannot return to google_sheets" in compact_sql
    assert "finance authority activation evidence is immutable" in compact_sql
    assert "historical_import boolean not null default false check (not historical_import)" in compact_sql
    assert "financial_sheets_projection_outbox" in compact_sql
    assert "financial_sheets_projection_checkpoints" in compact_sql
    assert "trg_projects_sheets_projection_update" in compact_sql
    assert "trg_financial_export_sheets_projection_insert" in compact_sql


def test_production_bootstrap_orders_prerequisite_project_schema_before_finance_through_035():
    migrations = load_production_bootstrap_migrations(ROOT / "dashboard_api" / "migrations")

    assert [migration.version for migration in migrations] == list(range(1, 36))
    combined = "\n".join(migration.sql for migration in migrations).lower()
    assert combined.index("create table if not exists financial_ledger") < combined.index(
        "create index if not exists idx_financial_ledger_dashboard_scope"
    )
    assert combined.index("create table if not exists projects") < combined.index(
        "create table if not exists financial_transactions"
    )
    assert "insert into project_issuer_profiles" not in combined
    assert "insert into projects" not in combined
    assert "historical_import boolean not null default false check (not historical_import)" in " ".join(
        combined.split()
    )


class _Cursor:
    def __init__(self, applied=()):
        self.applied = list(applied)
        self.executed = []
        self._result = None

    def execute(self, sql, params=None):
        self.executed.append((sql, params))
        normalized = " ".join(sql.split()).lower()
        if "from financial_schema_migrations" in normalized and "select version" in normalized:
            self._result = list(self.applied)
        elif "pg_try_advisory_xact_lock" in normalized:
            self._result = [(True,)]
        elif "select max(version)" in normalized:
            self._result = [(self.applied[-1][0] if self.applied else None,)]
        elif "select checksum" in normalized:
            version = params[0]
            row = next((item for item in self.applied if item[0] == version), None)
            self._result = [(row[1],)] if row else []
        else:
            self._result = []

    def fetchall(self):
        return list(self._result or [])

    def fetchone(self):
        rows = self.fetchall()
        return rows[0] if rows else None

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False


class _Connection:
    def __init__(self, cursor):
        self._cursor = cursor
        self.commits = 0
        self.rollbacks = 0

    def cursor(self):
        return self._cursor

    def commit(self):
        self.commits += 1

    def rollback(self):
        self.rollbacks += 1

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False


def test_one_shot_migration_uses_advisory_lock_and_records_checksum_once():
    migration = Migration(9, "009_test.sql", "SELECT 1", hashlib.sha256(b"SELECT 1").hexdigest())
    cursor = _Cursor()
    connection = _Connection(cursor)

    result = apply_financial_migrations(
        "postgres://test",
        migrations=[migration],
        connection_factory=lambda _dsn: connection,
    )

    sql = "\n".join(item[0] for item in cursor.executed).lower()
    assert "pg_try_advisory_xact_lock" in sql
    assert "insert into financial_schema_migrations" in sql
    assert result == {"applied": [9], "current_version": 9, "ready": True}
    assert connection.commits == 1


def test_staged_migration_target_defers_031_but_supports_it_for_rollback():
    migration_030 = Migration(
        30,
        "030_test.sql",
        "SELECT 30",
        hashlib.sha256(b"SELECT 30").hexdigest(),
    )
    migration_031 = Migration(
        31,
        "031_test.sql",
        "SELECT 31",
        hashlib.sha256(b"SELECT 31").hexdigest(),
    )
    fresh_cursor = _Cursor()
    fresh_connection = _Connection(fresh_cursor)

    result = apply_financial_migrations(
        "postgres://test",
        migrations=[migration_030, migration_031],
        apply_through=30,
        connection_factory=lambda _dsn: fresh_connection,
    )

    assert result == {"applied": [30], "current_version": 30, "ready": True}
    executed = [sql for sql, _params in fresh_cursor.executed]
    assert migration_030.sql in executed
    assert migration_031.sql not in executed

    upgraded_cursor = _Cursor(applied=[
        (30, migration_030.sha256, migration_030.filename),
        (31, migration_031.sha256, migration_031.filename),
    ])
    upgraded_connection = _Connection(upgraded_cursor)
    rollback_result = apply_financial_migrations(
        "postgres://test",
        migrations=[migration_030, migration_031],
        apply_through=30,
        connection_factory=lambda _dsn: upgraded_connection,
    )

    assert rollback_result == {"applied": [], "current_version": 31, "ready": True}
    assert migration_031.sql not in [sql for sql, _params in upgraded_cursor.executed]


def test_runner_keeps_migration_sql_and_ledger_insert_in_one_transaction():
    sql = """-- outer wrapper
BEGIN;
DO $$
BEGIN
    PERFORM 31;
END;
$$;
SELECT 31;
COMMIT;
"""
    migration = Migration(
        31,
        "031_test.sql",
        sql,
        hashlib.sha256(sql.encode()).hexdigest(),
    )
    cursor = _Cursor()
    connection = _Connection(cursor)

    result = apply_financial_migrations(
        "postgres://test",
        migrations=[migration],
        connection_factory=lambda _dsn: connection,
    )

    executed = [statement for statement, _params in cursor.executed]
    migration_statement = next(
        statement for statement in executed if "SELECT 31;" in statement
    )
    assert "BEGIN;" not in migration_statement
    assert "COMMIT;" not in migration_statement
    assert "BEGIN\n    PERFORM 31;\nEND;" in migration_statement
    assert executed.index(migration_statement) < next(
        index
        for index, statement in enumerate(executed)
        if "INSERT INTO financial_schema_migrations" in statement
    )
    assert connection.commits == 1
    assert result["applied"] == [31]


def test_schema_readiness_is_read_only_and_rejects_checksum_drift():
    migration = Migration(9, "009_test.sql", "SELECT 1", hashlib.sha256(b"SELECT 1").hexdigest())
    cursor = _Cursor(applied=[(9, "0" * 64, "009_test.sql")])
    connection = _Connection(cursor)

    with pytest.raises(FinancialSchemaError, match="checksum"):
        verify_financial_schema(
            "postgres://test",
            migrations=[migration],
            minimum=9,
            maximum=9,
            connection_factory=lambda _dsn: connection,
        )

    assert connection.commits == 0
    assert not any("create table" in sql.lower() for sql, _ in cursor.executed)
    assert APPLICATION_SCHEMA_MIN <= APPLICATION_SCHEMA_MAX


def test_schema_readiness_default_verifies_complete_production_bootstrap():
    migrations = load_production_bootstrap_migrations(
        ROOT / "dashboard_api" / "migrations"
    )
    cursor = _Cursor(
        applied=[
            (migration.version, migration.sha256, migration.filename)
            for migration in migrations
        ]
    )
    connection = _Connection(cursor)

    result = verify_financial_schema(
        "postgres://test",
        connection_factory=lambda _dsn: connection,
    )

    assert result["current_version"] == 35
    assert result["checksums_verified"] == 35
    assert connection.commits == 0


def test_migration_refuses_to_modify_a_schema_newer_than_the_release():
    migration = Migration(9, "009_test.sql", "SELECT 1", hashlib.sha256(b"SELECT 1").hexdigest())
    cursor = _Cursor(applied=[(10, "1" * 64, "010_future.sql")])
    connection = _Connection(cursor)

    with pytest.raises(FinancialSchemaError, match="newer"):
        apply_financial_migrations(
            "postgres://test",
            migrations=[migration],
            connection_factory=lambda _dsn: connection,
        )

    assert not any(sql == migration.sql for sql, _ in cursor.executed)
