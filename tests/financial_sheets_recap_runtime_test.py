from __future__ import annotations

from contextlib import contextmanager
from datetime import datetime, timezone
import sys

import services.financial_sheets_recap_runtime as recap_runtime
from services.finance_sheets_recap import FINANCE_TABS
from services.financial_sheets_recap_runtime import (
    FinanceRecapError,
    FinancialSheetsRecapWorker,
    GoogleFinanceRecapWorkbook,
    _error_code,
    _recap_enabled,
    ensure_financial_sheets_recap_schema,
    finance_sheets_sync_status,
    verify_financial_recap_drive_file,
)


class FakeStore:
    def __init__(self, current_ids):
        self.current_ids = list(current_ids)
        self.last_id = self.current_ids[-1]
        self.saved = None
        self.writes = []

    @contextmanager
    def worker_lock(self):
        yield

    def current_outbox_id(self):
        return self.current_ids.pop(0) if self.current_ids else self.last_id

    def checkpoint(self):
        return self.saved

    def set_checkpoint(self, **values):
        if self.saved is None:
            self.saved = {
                "workbook_id": "recap-id", "last_outbox_id": 0,
                "snapshot_sha256": None, "project_count": 0,
                "transaction_count": 0, "debt_count": 0,
            }
        self.saved.update({key: value for key, value in values.items() if value is not None})
        self.saved["status"] = values["status"]
        self.writes.append(dict(values))


class FakeWorkbook:
    def __init__(self):
        self.tables = None
        self.status_rows = None
        self.status_writes = 0

    def replace_tables(self, tables, *, status_rows):
        self.tables = tables
        self.status_rows = status_rows

    def write_sync_status(self, status_rows):
        self.status_rows = status_rows
        self.status_writes += 1


def minimal_snapshot():
    project = {
        "id": "p-1", "name": "Mural Sekolah", "company": "Holla",
        "status": "active", "wallet": "CV HB(101)",
    }
    transaction = {
        "canonical_transaction_id": "tx-1", "transaction_version": 1,
        "transaction_date": "2026-12-17", "transaction_type": "Pemasukan",
        "amount": 1_000_000, "admin_fee": 0, "project_id": "p-1",
        "scope": "project", "input_source": "dashboard",
    }
    return {"transactions": [transaction], "wallets": []}, [project], []


def test_error_code_redacts_provider_details_but_classifies_operator_action():
    assert _error_code(FinanceRecapError("Google Drive file does not match the configured recap identity")) == "destination_identity"
    assert _error_code(FinanceRecapError("recap workbook must be restricted and editable by the service account")) == "destination_permission"
    assert _error_code(FinanceRecapError("Google Sheets readback differs in tab Holla")) == "google_readback"


def test_recap_requires_explicit_enable_even_when_all_destination_config_exists(monkeypatch):
    monkeypatch.delenv("FINANCIAL_RECAP_ENABLED", raising=False)
    for name in (
        "KOYEB_SERVICE_ID", "STATE_DATABASE_URL", "GOOGLE_CREDENTIALS",
        "FINANCIAL_RECAP_SHEETS_ID", "FINANCIAL_RECAP_SHEETS_TITLE",
        "FINANCIAL_RECAP_OWNER_EMAIL",
    ):
        monkeypatch.setenv(name, "configured-but-not-authorized")

    assert _recap_enabled() is False
    monkeypatch.setenv("FINANCIAL_RECAP_ENABLED", "true")
    assert _recap_enabled() is True


def test_worker_replays_changed_outbox_and_marks_sheet_synced_after_readback():
    store = FakeStore([7, 7, 7, 7, 7, 7])
    workbook = FakeWorkbook()
    loads = []

    def load_snapshot():
        loads.append(1)
        return minimal_snapshot()

    worker = FinancialSheetsRecapWorker(
        dsn="unused", workbook_id="recap-id", expected_title="Finance Recap",
        store=store, workbook=workbook, snapshot_loader=load_snapshot,
    )
    first = worker.sync_once()
    second = worker.sync_once()

    assert first["status"] == "synced"
    assert first["project_count"] == 1
    assert first["transaction_count"] == 1
    assert second["status"] == "idle"
    # The worker reads the canonical snapshot even when the durable outbox
    # watermark is unchanged, so a missed trigger cannot hide a new row.
    assert len(loads) == 2
    assert workbook.status_writes == 1
    assert workbook.status_rows[-3:] == [
        ["status", "synced"], ["last_outbox_id", 7],
        ["snapshot_sha256", first["snapshot_sha256"]],
    ]


def test_worker_leaves_a_pending_checkpoint_when_changes_arrive_during_projection():
    store = FakeStore([7, 7, 8, 8, 8, 8])
    workbook = FakeWorkbook()
    worker = FinancialSheetsRecapWorker(
        dsn="unused", workbook_id="recap-id", expected_title="Finance Recap",
        store=store, workbook=workbook, snapshot_loader=minimal_snapshot,
    )

    result = worker.sync_once()

    assert result["status"] == "pending"
    assert store.saved["status"] == "pending"
    assert store.saved["last_outbox_id"] == 7
    assert workbook.status_rows[-3:-1] == [["status", "pending"], ["last_outbox_id", 7]]


def test_recap_sheet_date_cells_are_real_sortable_sheets_dates():
    serial = GoogleFinanceRecapWorkbook._sheet_cell("Holla", 0, "2026-12-17")
    assert serial == 46373
    assert GoogleFinanceRecapWorkbook._sheet_cell("Holla", 0, "not-a-date") == "not-a-date"
    assert GoogleFinanceRecapWorkbook._sheet_cell("Holla", 1, "2026-12-17") == "2026-12-17"
    assert "Daftar Project" in FINANCE_TABS


def test_recap_snapshot_uses_one_repeatable_read_connection_sequentially(monkeypatch):
    calls = []
    class Connection:
        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def execute(self, statement):
            calls.append(("isolation", statement))

    connection = Connection()

    active = False

    def read(name, value, supplied_connection):
        nonlocal active
        assert supplied_connection is connection
        assert not active
        active = True
        calls.append((name, supplied_connection))
        active = False
        return value

    class FakeTransactions:
        def list_effective_transactions(self, *, connection):
            return read("transactions", [], connection)

    class FakeProjects:
        def list_projects(self, *, connection):
            return read("projects", [], connection)

    class FakeDebts:
        def list_debts(self, *, connection):
            return read("debts", [], connection)

    class FakeRegistry:
        def registry(self, *, connection):
            return read("registry", {}, connection)

    monkeypatch.setitem(
        sys.modules,
        "psycopg",
        type("Psycopg", (), {"connect": staticmethod(lambda _dsn: connection)}),
    )
    monkeypatch.setattr(recap_runtime, "CanonicalFinanceService", lambda _repo: FakeTransactions())
    monkeypatch.setattr(recap_runtime, "InterwalletDebtService", lambda _repo: FakeDebts())
    monkeypatch.setattr(recap_runtime, "ProjectDocumentRepository", lambda _dsn: FakeProjects())
    monkeypatch.setattr(recap_runtime, "CanonicalDashboardRepository", lambda _dsn: FakeRegistry())
    monkeypatch.setattr(
        recap_runtime,
        "build_canonical_dashboard_snapshot",
        lambda **kwargs: kwargs,
    )

    snapshot, projects, debts = recap_runtime._load_canonical_snapshot("postgresql://test")

    assert calls == [
        ("isolation", "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY"),
        ("transactions", connection),
        ("projects", connection),
        ("debts", connection),
        ("registry", connection),
    ]
    assert snapshot["registry"] == {}
    assert projects == []
    assert debts == []


def test_recap_schema_applies_only_after_canonical_tables_are_present_and_locks_migration():
    statements = []

    class Cursor:
        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def execute(self, statement, _params=None):
            statements.append(str(statement))

        @staticmethod
        def fetchone():
            return ("projects", "financial_export_outbox")

    class Connection:
        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        @staticmethod
        def cursor():
            return Cursor()

        def commit(self):
            statements.append("COMMIT")

    ensure_financial_sheets_recap_schema(
        "postgresql://test",
        connection_factory=lambda dsn: Connection() if dsn == "postgresql://test" else None,
    )

    assert "pg_advisory_xact_lock" in statements[0]
    assert "to_regclass('public.projects')" in statements[1]
    migration = statements[2]
    assert "financial_sheets_projection_checkpoints" in migration
    assert "trg_projects_sheets_projection_update" in migration
    assert "FOR EACH ROW WHEN (" in migration
    assert ")\nEXECUTE FUNCTION enqueue_financial_sheets_projection_change();" in migration
    assert "trg_financial_export_sheets_projection_insert" in migration
    assert "uq_financial_sheets_projection_bootstrap" in migration
    assert "ON CONFLICT DO NOTHING" in migration
    assert statements[-1] == "COMMIT"


def test_recap_schema_fails_closed_when_canonical_tables_are_missing():
    class Cursor:
        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        @staticmethod
        def execute(_statement, _params=None):
            return None

        @staticmethod
        def fetchone():
            return ("projects", None)

    class Connection:
        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        @staticmethod
        def cursor():
            return Cursor()

    try:
        ensure_financial_sheets_recap_schema(
            "postgresql://test", connection_factory=lambda _dsn: Connection()
        )
    except FinanceRecapError as exc:
        assert "canonical Project and finance export tables" in str(exc)
    else:
        raise AssertionError("recap schema must fail closed without canonical tables")


def test_recap_drive_target_must_be_a_live_sheet_owned_by_the_configured_account():
    class Response:
        def json(self):
            return {
                "id": "recap-id", "name": "Finance Recap",
                "mimeType": "application/vnd.google-apps.spreadsheet",
                "trashed": False, "permissions": [{"type": "user"}],
                "capabilities": {"canEdit": True},
                "owners": [{"emailAddress": "finance-owner@example.test"}],
            }

    class Client:
        def __init__(self):
            self.request_args = None

        def request(self, *args, **kwargs):
            self.request_args = (args, kwargs)
            return Response()

    client = Client()
    verify_financial_recap_drive_file(
        client, workbook_id="recap-id", expected_title="Finance Recap",
        expected_owner_email="Finance-Owner@example.test",
    )
    assert client.request_args[0][0] == "get"
    assert client.request_args[0][1].endswith("/drive/v3/files/recap-id")
    assert "owners(emailAddress)" in client.request_args[1]["params"]["fields"]

    class WrongOwnerResponse(Response):
        def json(self):
            value = super().json()
            value["owners"] = [{"emailAddress": "someone-else@example.test"}]
            return value

    client.request = lambda *_args, **_kwargs: WrongOwnerResponse()
    try:
        verify_financial_recap_drive_file(
            client, workbook_id="recap-id", expected_title="Finance Recap",
            expected_owner_email="finance-owner@example.test",
        )
    except FinanceRecapError as exc:
        assert "configured recap identity" in str(exc)
    else:
        raise AssertionError("recap must refuse to write to a workbook with the wrong owner")

    for permissions, can_edit in [
        ([{"type": "user"}, {"type": "anyone"}], True),
        ([{"type": "domain"}], True),
        (None, True),
        ([{"type": "user"}], False),
    ]:
        class UnsafeResponse(Response):
            def json(self):
                return {**super().json(), "permissions": permissions, "capabilities": {"canEdit": can_edit}}

        client.request = lambda *_args, **_kwargs: UnsafeResponse()
        try:
            verify_financial_recap_drive_file(
                client, workbook_id="recap-id", expected_title="Finance Recap",
                expected_owner_email="finance-owner@example.test",
            )
        except FinanceRecapError as exc:
            assert "restricted and editable" in str(exc)
        else:
            raise AssertionError("a public or unverified recap must never receive finance data")


def test_new_workbook_reuses_the_only_empty_sheet_and_validates_metadata_fields():
    class Tab:
        def __init__(self, title, key):
            self.title, self.id = title, key

        def get_all_values(self):
            return []

        def update_title(self, title):
            self.title = title

    class Book:
        id = "recap-id"
        title = "Finance Recap"

        def __init__(self):
            self.tabs = [Tab("Sheet1", 0)]

        def worksheets(self):
            return self.tabs

        def add_worksheet(self, title, rows, cols):
            assert cols >= 26
            self.tabs.append(Tab(title, len(self.tabs)))
            return self.tabs[-1]

        def values_batch_clear(self, body):
            assert len(body["ranges"]) == len(FINANCE_TABS)

        def values_batch_update(self, body):
            assert body["valueInputOption"] == "RAW"

        def fetch_sheet_metadata(self, params):
            assert "title,hidden,gridProperties(frozenRowCount)" in params["fields"]
            return {"sheets": [{"properties": {"sheetId": tab.id, "title": tab.title}} for tab in self.tabs]}

        def batch_update(self, body):
            assert any("addProtectedRange" in req for req in body["requests"])

    book = Book()
    recap = GoogleFinanceRecapWorkbook(
        book, workbook_id=book.id, expected_title=book.title,
        service_account_email="service@example.test",
    )
    recap.ensure_layout()
    assert [tab.title for tab in book.tabs] == list(FINANCE_TABS)
    assert book.tabs[0].id == 0


def test_owner_sync_status_covers_every_state_without_error_details(monkeypatch):
    synced_at = datetime(2026, 1, 2, 3, 15, tzinfo=timezone.utc)
    base = {**recap_runtime._state, "last_synced_at": synced_at, "last_error_code": None}
    cases = [
        ({"enabled": False, "ready": False}, "disabled"),
        ({"enabled": True, "ready": False}, "pending"),
        ({"enabled": True, "ready": True}, "synced"),
        ({"enabled": True, "ready": False, "last_error_code": "destination_permission"}, "failed"),
    ]
    for values, expected in cases:
        monkeypatch.setattr(recap_runtime, "_state", {**base, **values})
        assert finance_sheets_sync_status() == {
            "status": expected, "last_synced_at": "2026-01-02T03:15:00+00:00",
        }
