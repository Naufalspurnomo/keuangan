from __future__ import annotations

from datetime import datetime, timezone
from uuid import uuid4
from unittest.mock import patch

import pytest

from services.canonical_finance import CanonicalFinanceService
from services.financial_transaction_repository import InMemoryFinancialRepository
from services.inflow_fee_repair import REPAIR_REASON, repair_target, run_if_enabled


ACTOR = {"id": "fixture", "role": "boss", "channel": "test"}
TARGET = {
    "chain_id": "",
    "project_id": str(uuid4()),
    "project_name": "PIM Jakarta",
    "amount": 7_000_000,
    "admin_fee": 175_000,
}


def legacy_service() -> tuple[CanonicalFinanceService, dict]:
    repository = InMemoryFinancialRepository()
    service = CanonicalFinanceService(repository)
    created = service.create_transaction(
        {
            "idempotency_key": "fixture-create-legacy-inflow",
            "scope": "project",
            "project_id": TARGET["project_id"],
            "wallet_id": str(uuid4()),
            "business_unit_id": str(uuid4()),
            "transaction_type": "inflow",
            "amount": TARGET["amount"],
            "admin_fee": TARGET["admin_fee"],
            "currency": "IDR",
            "category": "Pendapatan",
            "description": "Legacy inflow",
            "occurred_at": datetime.now(timezone.utc).isoformat(),
            "source": "dashboard",
            "source_reference": "legacy-fixture",
            "evidence": {},
        },
        actor=ACTOR,
    )["transaction"]
    stored = repository._records[created["id"]]
    cash_seen = False
    for posting in stored["postings"]:
        if posting["account_class"] == "cash" and not cash_seen:
            posting["signed_amount"] = TARGET["amount"] + TARGET["admin_fee"]
            cash_seen = True
        elif posting["account_class"] == "revenue":
            posting["signed_amount"] = -(TARGET["amount"] + TARGET["admin_fee"])
        else:
            posting["signed_amount"] = 0
    target = {**TARGET, "chain_id": created["id"]}
    return service, target


def test_repairs_legacy_cash_with_immutable_reversal_and_repost() -> None:
    service, target = legacy_service()
    result = repair_target(service, target, actor=ACTOR)
    assert result["action"] == "repaired"
    assert result["cash"] == 6_825_000
    assert service.get_transaction(target["chain_id"])["reversed"] is True
    replacement = service.get_transaction(result["replacement_id"])["effective"]
    assert len(replacement["postings"]) == 4
    assert sum(p["signed_amount"] for p in replacement["postings"]) == 0
    assert sum(
        p["signed_amount"] for p in replacement["postings"]
        if p["account_class"] == "cash"
    ) == 6_825_000


def test_second_run_is_a_noop_after_success() -> None:
    service, target = legacy_service()
    first = repair_target(service, target, actor=ACTOR)
    second = repair_target(service, target, actor=ACTOR)
    assert first["replacement_id"] == second["replacement_id"]
    assert second["action"] == "resumed"
    assert second["duplicate"] is True
    assert len(service.list_effective_transactions()) == 1


def test_resumes_after_crash_between_reverse_and_repost() -> None:
    service, target = legacy_service()
    state = service.get_transaction(target["chain_id"])
    service.reverse_transaction(
        target["chain_id"],
        {
            "idempotency_key": f"repair-inflow-fee:v1:reverse:{target['chain_id']}",
            "expected_version": state["version"],
            "reason": REPAIR_REASON,
        },
        actor=ACTOR,
    )
    result = repair_target(service, target, actor=ACTOR)
    assert result["action"] == "resumed"
    assert result["cash"] == 6_825_000
    assert len(service.get_transaction(target["chain_id"])["history"]) == 2


def test_rejects_unexpected_chain_identity_without_writing() -> None:
    service, target = legacy_service()
    with pytest.raises(RuntimeError, match="identity mismatch"):
        repair_target(service, {**target, "amount": 1}, actor=ACTOR)
    state = service.get_transaction(target["chain_id"])
    assert state["reversed"] is False
    assert len(state["history"]) == 1


def test_autorun_gate_is_fail_closed() -> None:
    with patch.dict("os.environ", {}, clear=True):
        assert run_if_enabled()["status"] == "disabled"
    with patch.dict("os.environ", {"FINANCE_REPAIR_INFLOW_FEE_AUTORUN": "1"}, clear=True):
        assert run_if_enabled()["status"] == "non_koyeb_noop"
    with patch.dict(
        "os.environ",
        {
            "FINANCE_REPAIR_INFLOW_FEE_AUTORUN": "1",
            "KOYEB_GIT_SHA": "a" * 40,
        },
        clear=True,
    ):
        with pytest.raises(RuntimeError, match="database DSN"):
            run_if_enabled()
    with patch.dict(
        "os.environ",
        {
            "FINANCE_REPAIR_INFLOW_FEE_AUTORUN": "1",
            "DATABASE_URL": "postgresql://isolated-test/db",
            "KOYEB_GIT_SHA": "invalid",
        },
        clear=True,
    ):
        with pytest.raises(RuntimeError, match="40-character"):
            run_if_enabled()
