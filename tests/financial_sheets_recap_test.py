from __future__ import annotations

from services.finance_sheets_recap import (
    FINANCE_TABS,
    build_finance_recap_tables,
    finance_recap_snapshot_hash,
)


def project(project_id: str, name: str, company: str, status: str = "active"):
    return {
        "id": project_id,
        "name": name,
        "client_name": "Klien",
        "client_company": "Klien PT",
        "company": company,
        "wallet": "CV HB(101)" if company in {"Holla", "Hojja"} else "TX SBY(216)",
        "status": status,
        "start_date": "2026-12-01",
        "completion_date": None,
    }


def tx(tx_id: str, *, project_id: str, kind: str, amount: int, fee: int = 0, scope: str = "project"):
    return {
        "canonical_transaction_id": tx_id,
        "transaction_version": 1,
        "transaction_date": "2026-12-17",
        "transaction_type": kind,
        "amount": amount,
        "admin_fee": fee,
        "wallet": "CV HB(101)",
        "company": "Holla",
        "project": "Mural Kantor",
        "project_id": project_id or None,
        "scope": scope,
        "category": "Administrasi dan Pengiriman",
        "office_category": "Administrasi dan Pengiriman" if scope == "office" else None,
        "notes": "Biaya pengiriman",
        "input_source": "dashboard",
    }


def snapshot(transactions):
    return {
        "transactions": transactions,
        "wallets": [{"wallet_id": "wallet-1", "name": "CV HB(101)"}],
    }


def test_company_tabs_include_canonical_transactions_and_separate_shared_wallet_companies():
    holla = project("p-holla", "Mural", "Holla")
    hojja = project("p-hojja", "Fabrication", "Hojja")
    tables = build_finance_recap_tables(
        snapshot([
            tx("tx-holla", project_id=holla["id"], kind="Pemasukan", amount=200_000, fee=5_000),
            {**tx("tx-hojja", project_id=hojja["id"], kind="Pengeluaran", amount=80_000), "project": hojja["name"], "company": "HOJJA"},
        ]),
        project_records=[holla, hojja], debt_records=[],
    )
    assert len(tables["Holla"]) == 1
    assert len(tables["Hojja"]) == 1
    # The table separates gross income from its admin fee, while the Project
    # rollup counts that fee once as cash outflow.
    assert tables["Holla"][0][6:9] == [200_000, 0, 5_000]
    assert tables["Hojja"][0][6:9] == [0, 80_000, 0]
    assert {row[2] for row in tables["Daftar Project"]} == {"Holla", "Hojja"}


def test_project_without_transactions_is_kept_and_investor_share_is_five_percent_of_income_only():
    holla = project("p-holla", "Project Selesai", "Holla", "completed")
    hojja = project("p-hojja", "Project Aktif", "Hojja")
    tables = build_finance_recap_tables(
        snapshot([
            tx("tx-income", project_id=holla["id"], kind="Pemasukan", amount=1_000_000, fee=50_000),
            tx("tx-expense", project_id=holla["id"], kind="Pengeluaran", amount=900_000),
        ]),
        project_records=[holla, hojja], debt_records=[],
    )
    income_project = next(row for row in tables["Daftar Project"] if row[0] == holla["id"])
    empty_project = next(row for row in tables["Daftar Project"] if row[0] == hojja["id"])
    assert income_project[8:] == [2, 1_000_000, 950_000, 50_000, 50_000]
    assert empty_project[8:] == [0, 0, 0, 0, 0]


def test_office_and_group_rows_are_kept_in_separate_tabs_and_debt_uses_wallet_ids():
    office = tx("tx-office", project_id="", kind="Pengeluaran", amount=25_000, scope="office")
    group = tx("tx-group", project_id="", kind="Pemasukan", amount=200_000, scope="group")
    debt = {
        "id": "debt-1", "occurred_at": "2026-12-01T00:00:00Z", "due_at": None,
        "lender_wallet_id": "wallet-1", "borrower_wallet_id": "wallet-2", "principal": 300_000,
        "repaid": 100_000, "outstanding": 200_000, "status": "open", "version": 2,
    }
    data = snapshot([office, group])
    data["wallets"].append({"wallet_id": "wallet-2", "name": "TX SBY(216)"})
    tables = build_finance_recap_tables(
        data, project_records=[], debt_records=[debt],
        export_events=[{"id": "export-1", "aggregate_type": "debt", "aggregate_id": "debt-1", "aggregate_version": 2, "export_key": "debt:debt-1:v2", "payload": {"status": "open"}}],
    )
    assert tables["Operasional Kantor"][0][5] == 25_000
    assert tables["Lainnya"][0][2] == "Mural Kantor"
    assert len(tables["Hutang"]) == 1
    assert tables["Hutang"][0][3:8] == ["CV HB(101)", "TX SBY(216)", 300_000, 100_000, 200_000]
    assert len(tables["_CANONICAL_FINANCE_EXPORT"]) == 1


def test_sheet_table_manifest_hash_is_order_stable_and_headers_are_defined():
    tables = {name: [] for name in FINANCE_TABS}
    tables["Holla"] = [["2026-12-17", "Pemasukan", "Mural", "Klien", "DP", 100, 100, 0, 0, "CV HB(101)", "dashboard", "tx-1", 1]]
    reordered = dict(reversed(list(tables.items())))
    assert finance_recap_snapshot_hash(tables) == finance_recap_snapshot_hash(reordered)
    assert FINANCE_TABS["Daftar Project"][0] == "ID Project"
