"""No database or provider needed: exercise report delivery and evidence boundaries."""
from __future__ import annotations

import json
from unittest.mock import Mock

import pytest

from dashboard_api.agent_routes import public_run
from services.agent.runner import AgentRunner, MAX_CALLS, history
from services.agent.verification import UNVERIFIED_MESSAGE, current_amounts, unverified_amounts


def tool(name, payload):
    return [
        {"role": "assistant", "tool_calls": [{"id": name, "function": {"name": name}}]},
        {"role": "tool", "tool_call_id": name, "content": json.dumps(payload)},
    ]


def make_run(messages=None, **overrides):
    return {
        "id": "run", "conversation_id": "conversation", "prompt": "Cek saldo Rp999.999",
        "status": "running", "state": {"messages": messages or [], "calls": 1},
        "steps": [], "plan": None, "files": [], "answer": None, "error": None,
        "model": "test", "created_at": "now", "updated_at": "now", **overrides,
    }


def test_current_structured_results_not_chat_notes_or_counts():
    messages = [
        {"role": "user", "content": "Rp999.999"},
        {"role": "assistant", "content": "Rp888.888"},
        *tool("ringkasan_keuangan", {"total_periode": {"pemasukan": 300000, "selisih": -200000,
                                                      "pengeluaran": 500000, "jumlah_transaksi": 10},
                                    "catatan": "Rp777.777", "project": {"Aktif": 35}}),
        *tool("cari_transaksi", {"transaksi": [{"arah": "keluar", "jumlah": 250000, "keterangan": "Rp666.666"}]}),
        *tool("cari_project", {"jumlah": 99999, "project": []}),
    ]
    known = current_amounts(messages)
    assert unverified_amounts("Rp300.000, -Rp200.000, Rp250.000, 0,5 juta", known) == []
    assert unverified_amounts("Rp999.999 Rp888.888 Rp777.777 Rp666.666 Rp99.999 Rp35 Rp10 Rp200.000 Rp0 Rp300.001", known) == [
        "Rp999.999", "Rp888.888", "Rp777.777", "Rp666.666", "Rp99.999", "Rp35", "Rp10",
        "Rp200.000", "Rp0", "Rp300.001",
    ]


def test_invalid_currency_does_not_bypass_with_rounding_or_failed_tool():
    messages = [*tool("cari_transaksi", {"error": "Rp800.000"}),
                *tool("ringkasan_keuangan", {"total_saldo": 800001})]
    assert unverified_amounts("Rp800.000 800rb Rp0", current_amounts(messages)) == [
        "Rp800.000", "800rb", "Rp0",
    ]


def test_unverified_answer_is_retried_once_and_then_withheld():
    runner = AgentRunner(Mock(), Mock(), lambda: {})
    run = make_run()
    previous = [{"role": "assistant", "content": "Rp999.999"}]
    runner._finish(run, "Saldo Rp999.999", [*previous, *run["state"]["messages"]])
    assert run["status"] == "running" and run["state"]["rechecked"]
    runner._finish(run, "Saldo Rp999.999", previous)
    assert run["status"] == "failed"
    assert run["error"] == UNVERIFIED_MESSAGE and run["answer"] is None
    assert run["state"]["unverified"] == ["Rp999.999"]
    assert "Rp999.999" not in json.dumps({key: value for key, value in public_run(run).items() if key != "prompt"})
    assert not any("Saldo Rp999.999" in str(message) for message in history([run]))


def test_valid_answer_after_retry_is_released():
    runner = AgentRunner(Mock(), Mock(), lambda: {})
    run = make_run()
    runner._finish(run, "Saldo Rp999.999", [])
    run["state"]["messages"].extend(tool("ringkasan_keuangan", {"total_saldo": 123456}))
    runner._finish(run, "Saldo Rp123.456", [])
    assert run["status"] == "done" and run["answer"] == "Saldo Rp123.456"
    assert not run["state"]["unverified"]


def test_invalid_file_text_blocks_even_when_final_reply_is_clean():
    store = Mock()
    store.file.return_value = {"title": "Laporan", "sections": [{"kind": "text", "text": "Laba Rp999.999"}]}
    runner = AgentRunner(store, Mock(), lambda: {})
    run = make_run(files=[{"position": 0}])
    run["state"]["calls"] = MAX_CALLS
    runner._finish(run, "Laporan selesai.", [])
    assert run["status"] == "failed" and not run["files"]
    assert run["state"]["unverified"] == ["Rp999.999"]


def test_draft_model_text_and_files_are_not_public():
    run = make_run(files=[{"position": 0}], steps=[{"kind": "catatan", "label": "Rp999.999"}])
    result = public_run(run, "Rp999.999")
    assert result["live"] is None and not result["files"] and not result["steps"]
    # Historical runs produced before the strict gate must also be withheld.
    run.update(status="done", answer="Rp999.999")
    run["state"]["unverified"] = ["Rp999.999"]
    result = public_run(run, "Rp999.999")
    assert result["answer"] is None and not result["files"] and result["error"] == UNVERIFIED_MESSAGE


def test_calculator_does_not_make_an_arbitrary_amount_a_fact():
    messages = tool("ringkasan_keuangan", {"total_saldo": 100000})
    arbitrary = tool("hitung", {"hasil": 900000})
    arbitrary[0]["tool_calls"][0]["function"]["arguments"] = json.dumps({"ekspresi": "900000"})
    assert unverified_amounts("Rp900.000", current_amounts(messages + arbitrary)) == ["Rp900.000"]
    legitimate = tool("hitung", {"hasil": 5000})
    legitimate[0]["tool_calls"][0]["function"]["arguments"] = json.dumps({"ekspresi": "100000*5/100"})
    assert unverified_amounts("Rp5.000", current_amounts(messages + legitimate)) == []


def test_formatted_document_amount_is_evidence():
    known = current_amounts(tool("dokumen_project", {"dokumen": [{"nilai": "Rp1.234.567"}]}))
    assert unverified_amounts("Total Rp1.234.567.", known) == []


def test_rejected_file_must_be_rebuilt_before_success():
    store = Mock()
    store.file.return_value = {"sections": [{"kind": "text", "text": "Laba Rp999.999"}]}
    runner = AgentRunner(store, Mock(), lambda: {})
    run = make_run(files=[{"position": 0}])
    runner._finish(run, "File siap.", [])
    assert run["status"] == "running" and not run["files"]
    runner._finish(run, "File siap.", [])
    assert run["status"] == "failed" and run["error"] == UNVERIFIED_MESSAGE


def ledger_fixture():
    def project(id, name, status):
        return {"project_id": id, "name": name, "lifecycle_status": status, "wallet": "CV HB",
                "company": "HOLLA", "started_on": "2025-01-01"}

    def tx(id, project_id, name, day, amount, kind, fee=0):
        return {"canonical_transaction_id": id, "transaction_version": 1, "transaction_date": day,
                "amount": amount, "admin_fee": fee, "transaction_type": kind, "scope": "project",
                "wallet": "CV HB", "company": "HOLLA", "project_id": project_id, "project": name}

    return {
        "meta": {"data_through": "2026-12-30"},
        "wallets": [{"name": "CV HB", "balance": 1234000}],
        "transactions": [
            tx("t1", "a", "A", "2025-10-01", 5000000, "Pemasukan"),
            tx("t2", "a", "A", "2026-09-01", 100000, "Pemasukan", 1000),
            tx("t3", "b", "B", "2026-12-30", 400000, "Pemasukan", 1000),
            tx("t4", "b", "B", "2026-12-30", 100000, "Pengeluaran", 1000),
            tx("t5", "c", "C", "2025-01-01", 200000, "Pemasukan"),
        ],
        "project_summaries": [project("a", "A", "completed"), project("b", "B", "active"), project("c", "C", "completed")],
        "debts": [],
    }


def test_yearly_project_ranking_excludes_prior_year_and_distinguishes_status():
    from services.agent.data import Ledger
    from services.agent.tools import Toolbox
    toolbox = Toolbox(lambda: Ledger(ledger_fixture()), Mock(), Mock(), "run", "plan", {}, [])
    args = {"dari": "2026-01-01", "sampai": "2026-12-30", "urut": "selisih"}
    result, _ = toolbox._cari_project(args)
    assert result["jumlah"] == 2
    assert [row["nama"] for row in result["project"]] == ["B", "A"]
    assert [row["selisih"] for row in result["project"]] == [298000, 99000]
    assert "laba_bersih" not in result["project"][1] and "status saat ini" in result["status_scope"]
    _, rows, footer = toolbox._table_cari_project(args)
    assert [row[0] for row in rows] == ["B", "A"]
    assert footer[-1] == ["Selisih", 397000]
    lifetime, _ = toolbox._cari_project({"urut": "selisih"})
    assert lifetime["jumlah"] == 3 and lifetime["project"][0]["nama"] == "A"


def test_annual_cash_summary_exposes_missing_months_and_admin_fees():
    from services.agent.data import Ledger
    from services.agent.tools import Toolbox
    toolbox = Toolbox(lambda: Ledger(ledger_fixture()), Mock(), Mock(), "run", "plan", {}, [])
    args = {"dari": "2026-01-01", "sampai": "2026-12-30"}
    result, _ = toolbox._ringkasan_keuangan(args)
    assert result["total_periode"] == {"pemasukan": 500000, "pengeluaran": 103000, "selisih": 397000, "jumlah_transaksi": 3}
    assert result["cakupan"]["data_sampai"] == "2026-12-30"
    assert len(result["cakupan"]["jumlah_transaksi_per_bulan"]) == 12
    assert result["cakupan"]["jumlah_transaksi_per_bulan"][0] == {"bulan": "2026-01", "jumlah": 0}
    assert result["cakupan"]["jumlah_transaksi_per_bulan"][-1]["jumlah"] == 2
    assert result["jumlah_project_bertransaksi_periode"] == 2
    assert result["total_saldo"] == 1234000
    _, rows, totals = toolbox._table_ringkasan_keuangan(args)
    assert [row[0] for row in rows] == ["2026-09", "2026-12"]
    assert totals[-1] == ["Selisih", 397000]


def test_snapshot_pinned_per_run_and_changed_restart_fails_closed():
    from services.agent.llm import LLMError
    from copy import deepcopy
    first = ledger_fixture()
    changed = deepcopy(first)
    changed["wallets"][0]["balance"] += 1000
    loader = Mock(side_effect=[first, changed, changed])
    runner = AgentRunner(Mock(), Mock(), loader)
    run = make_run()
    pinned = runner._current_ledger(run)
    assert runner._current_ledger(run) is pinned and loader.call_count == 1
    # Different run, fresh ledger.
    assert runner._current_ledger(make_run(id="new")).wallets != pinned.wallets
    runner._ledger = None
    with pytest.raises(LLMError, match="Data berubah"):
        runner._current_ledger(run)
    assert run["state"]["snapshot_changed"]


def test_reversed_income_outflow_and_cash_surplus_as_profit_are_withheld():
    from services.agent.verification import current_metrics, mislabeled_amounts
    messages = tool("ringkasan_keuangan", {
        "total_periode": {"pemasukan": 150000, "pengeluaran": 50000, "selisih": 100000},
    })
    metrics = current_metrics(messages)
    assert mislabeled_amounts("Pemasukan Rp150.000, pengeluaran Rp50.000, selisih kas Rp100.000.", metrics) == []
    assert mislabeled_amounts("Masuk Rp50.000, keluar Rp150.000, laba bersih Rp100.000.", metrics) == [
        "Masuk Rp50.000", "keluar Rp150.000", "laba bersih Rp100.000"]
    runner = AgentRunner(Mock(), Mock(), lambda: {})
    run = make_run(messages)
    run["state"]["calls"] = MAX_CALLS
    runner._finish(run, "Masuk Rp50.000, keluar Rp150.000.", [])
    assert run["status"] == "failed"


def test_dashboard_file_route_requires_completed_manifest(monkeypatch):
    import uuid
    from flask import Flask
    import dashboard_api.agent_routes as routes

    # Authorization is tested separately by the integration suite. This test
    # directly exercises the file delivery gate without needing PostgreSQL.
    monkeypatch.setattr(routes, "owner_required", lambda handler: handler)
    store, runner = Mock(), Mock()
    run_id = str(uuid.uuid4())
    run = make_run(id=run_id, files=[{"position": 0}])
    store.run.return_value = run
    store.file.return_value = {"sections": []}
    app = Flask(__name__)
    app.register_blueprint(routes.create_agent_blueprint(store, runner))
    client = app.test_client()
    path = f"/api/dashboard/v1/agent/runs/{run_id}/files/"
    assert client.get(path + "0").status_code == 404  # running
    run.update(status="done")
    run["state"]["unverified"] = ["Rp999.999"]
    assert client.get(path + "0").status_code == 404  # legacy flagged
    assert not store.file.called
    run["state"]["unverified"] = []
    assert client.get(path + "1").status_code == 404  # orphaned blob
    assert client.get(path + "0").status_code == 200  # delivered manifest
    store.file.assert_called_once_with(run_id, 0)
