from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from uuid import UUID

import pytest

from services.canonical_finance import (
    CanonicalFinanceService,
    FinanceConflict,
    FinanceValidationError,
)
from services.financial_transaction_repository import InMemoryFinancialRepository


NOW = datetime(2026, 11, 11, 9, 30, tzinfo=timezone.utc)
PROJECT_ID = "00000000-0000-4000-8000-000000000101"
WALLET_ID = "00000000-0000-4000-8000-000000000201"
UNIT_ID = "00000000-0000-4000-8000-000000000301"
ACTOR = {"id": "boss-1", "role": "boss", "channel": "dashboard"}


def payload(**changes):
    value = {
        "idempotency_key": "txn-create-00000001",
        "scope": "project",
        "project_id": PROJECT_ID,
        "wallet_id": WALLET_ID,
        "business_unit_id": UNIT_ID,
        "transaction_type": "inflow",
        "amount": 1_000_000,
        "currency": "IDR",
        "category": "project_revenue",
        "description": "Termin pertama",
        "occurred_at": NOW.isoformat(),
        "source": "dashboard",
        "evidence": {"receipt": "R-1"},
    }
    value.update(changes)
    return value


def make_service():
    repository = InMemoryFinancialRepository()
    return CanonicalFinanceService(repository), repository


def test_create_is_idempotent_balanced_and_authoritatively_read_back():
    service, repository = make_service()

    created = service.create_transaction(payload(), actor=ACTOR)
    replay = service.create_transaction(payload(), actor=ACTOR)

    assert created["duplicate"] is False
    assert replay == {**created, "duplicate": True}
    assert UUID(created["transaction"]["id"])
    assert created["transaction"]["version"] == 1
    assert sum(posting["signed_amount"] for posting in created["transaction"]["postings"]) == 0
    assert {posting["account_class"] for posting in created["transaction"]["postings"]} == {"cash", "revenue"}
    assert repository.outbox_count == 1
    assert service.get_transaction(created["transaction"]["id"])["effective"]["id"] == created["transaction"]["id"]


def test_same_idempotency_key_with_different_payload_is_rejected():
    service, _ = make_service()
    service.create_transaction(payload(), actor=ACTOR)

    with pytest.raises(FinanceConflict, match="idempotency"):
        service.create_transaction(payload(amount=2_000_000), actor=ACTOR)


def test_correction_preserves_original_and_replaces_effective_state():
    service, _ = make_service()
    original = service.create_transaction(payload(), actor=ACTOR)["transaction"]

    corrected = service.correct_transaction(
        original["id"],
        {
            "idempotency_key": "txn-correct-0000001",
            "expected_version": 1,
            "amount": 1_250_000,
            "description": "Termin pertama terkoreksi",
            "reason": "Nilai bukti bank diperbarui",
        },
        actor=ACTOR,
    )["transaction"]
    view = service.get_transaction(original["id"])

    assert corrected["status"] == "correction"
    assert corrected["revision_of_id"] == original["id"]
    assert corrected["version"] == 2
    assert view["effective"]["id"] == corrected["id"]
    assert view["effective"]["amount"] == 1_250_000
    assert [item["id"] for item in view["history"]] == [original["id"], corrected["id"]]


def test_correction_can_change_admin_fee_without_changing_amount():
    service, _ = make_service()
    original = service.create_transaction(payload(admin_fee=0), actor=ACTOR)["transaction"]

    corrected = service.correct_transaction(
        original["id"],
        {
            "idempotency_key": "txn-admin-fee-correction-01",
            "expected_version": 1,
            "admin_fee": 2_500,
            "reason": "Biaya admin pada bukti transfer ditambahkan",
        },
        actor=ACTOR,
    )["transaction"]

    assert corrected["amount"] == original["amount"]
    assert corrected["admin_fee"] == 2_500
    cash = sum(p["signed_amount"] for p in corrected["postings"] if p["account_class"] == "cash")
    assert cash == original["amount"] - 2_500


def test_material_buyer_can_be_corrected_without_rewriting_history():
    service, _ = make_service()
    original = service.create_transaction(payload(transaction_type="outflow", category="Bahan", evidence={"purchased_by": "Naufal"}), actor=ACTOR)["transaction"]
    correction = {"idempotency_key": "txn-buyer-correction-01", "expected_version": 1, "purchased_by": "Adit", "reason": "Perbaiki nama pembeli"}
    revised = service.correct_transaction(original["id"], correction, actor=ACTOR)["transaction"]
    assert revised["evidence"]["purchased_by"] == "Adit"
    assert service.get_transaction(original["id"])["history"][0]["evidence"]["purchased_by"] == "Naufal"
    replay = service.correct_transaction(original["id"], correction, actor=ACTOR)
    assert replay["duplicate"] is True


def test_buyer_is_removed_when_category_is_corrected_away_from_material():
    service, _ = make_service()
    original = service.create_transaction(payload(transaction_type="outflow", category="Bahan", evidence={"purchased_by": "Naufal"}), actor=ACTOR)["transaction"]
    revised = service.correct_transaction(original["id"], {"idempotency_key": "txn-category-correction-01", "expected_version": 1, "category": "Gaji", "reason": "Perbaiki kategori"}, actor=ACTOR)["transaction"]
    assert "purchased_by" not in revised["evidence"]


def test_buyer_is_rejected_outside_material_expense():
    service, _ = make_service()
    original = service.create_transaction(payload(), actor=ACTOR)["transaction"]
    with pytest.raises(FinanceValidationError, match="purchased_by"):
        service.correct_transaction(original["id"], {"idempotency_key": "txn-buyer-invalid-00001", "expected_version": 1, "purchased_by": "Adit", "reason": "Perbaiki nama"}, actor=ACTOR)


def test_buyer_can_be_cleared_and_formula_prefix_is_rejected():
    service, _ = make_service()
    original = service.create_transaction(payload(transaction_type="outflow", category="Bahan", evidence={"purchased_by": "Naufal"}), actor=ACTOR)["transaction"]
    with pytest.raises(FinanceValidationError, match="purchased_by"):
        service.correct_transaction(original["id"], {"idempotency_key": "txn-buyer-formula-0001", "expected_version": 1, "purchased_by": "=1+1", "reason": "Perbaiki nama"}, actor=ACTOR)
    revised = service.correct_transaction(original["id"], {"idempotency_key": "txn-buyer-clear-00001", "expected_version": 1, "purchased_by": None, "reason": "Hapus nama yang keliru"}, actor=ACTOR)["transaction"]
    assert "purchased_by" not in revised["evidence"]


@pytest.mark.parametrize("direction,expected_cash", [("inflow", 900_000), ("outflow", -1_100_000)])
def test_admin_fee_is_a_separate_expense_in_balanced_postings(direction, expected_cash):
    service, _ = make_service()
    created = service.create_transaction(payload(transaction_type=direction, admin_fee=100_000), actor=ACTOR)["transaction"]
    postings = created["postings"]
    assert sum(item["signed_amount"] for item in postings) == 0
    assert sum(item["signed_amount"] for item in postings if item["account_class"] == "cash") == expected_cash
    assert sum(item["signed_amount"] for item in postings if item["account_class"] == "expense") == (100_000 if direction == "inflow" else 1_100_000)


def test_reversal_negates_the_original_postings_including_legacy_fees():
    service, repository = make_service()
    original = service.create_transaction(payload(admin_fee=2500), actor=ACTOR)["transaction"]
    legacy = repository._records[original["id"]]["postings"]
    legacy[0]["signed_amount"] = 1_002_500
    legacy[1]["signed_amount"] = -1_002_500
    del legacy[2:]
    reversal = service.reverse_transaction(original["id"], {"idempotency_key": "reverse-legacy-fee-01", "expected_version": 1, "reason": "Koreksi"}, actor=ACTOR)["transaction"]
    assert sorted((p["account_class"], p["signed_amount"]) for p in reversal["postings"]) == sorted((p["account_class"], -p["signed_amount"]) for p in legacy)


def test_metadata_correction_does_not_silently_recalculate_legacy_fee_postings():
    service, repository = make_service()
    original = service.create_transaction(payload(admin_fee=2500), actor=ACTOR)["transaction"]
    legacy = repository._records[original["id"]]["postings"]
    legacy[0]["signed_amount"] = 1_002_500
    legacy[1]["signed_amount"] = -1_002_500
    del legacy[2:]
    corrected = service.correct_transaction(original["id"], {"idempotency_key": "correct-legacy-notes-001", "expected_version": 1, "description": "Keterangan baru", "reason": "Perbaiki keterangan"}, actor=ACTOR)["transaction"]
    assert sorted((p["account_class"], p["signed_amount"]) for p in corrected["postings"]) == sorted((p["account_class"], p["signed_amount"]) for p in legacy)


def test_monetary_correction_of_inconsistent_legacy_cash_fails_closed():
    service, repository = make_service()
    original = service.create_transaction(payload(admin_fee=2500), actor=ACTOR)["transaction"]
    legacy = repository._records[original["id"]]["postings"]
    legacy[0]["signed_amount"] = 1_002_500
    legacy[1]["signed_amount"] = -1_002_500
    del legacy[2:]
    with pytest.raises(FinanceConflict, match="cash postings require reconciliation"):
        service.correct_transaction(original["id"], {"idempotency_key": "correct-legacy-amount-01", "expected_version": 1, "amount": 1_100_000, "reason": "Perbaiki nominal"}, actor=ACTOR)
    assert service.get_transaction(original["id"])["effective"]["id"] == original["id"]


def test_reconciliation_conflict_has_actionable_api_error():
    from flask import Flask
    from dashboard_api.canonical_finance_routes import _run
    from services.canonical_finance import FinanceReconciliationRequired

    def conflict():
        raise FinanceReconciliationRequired("cash postings require reconciliation")

    with Flask(__name__).app_context():
        response = _run(conflict)
        assert response.status_code == 409
        assert response.get_json()["error"]["code"] == "cash_reconciliation_required"
        assert "biaya admin" in response.get_json()["error"]["message"]


def test_create_and_correction_accept_backdated_business_instants():
    service, _ = make_service()
    original = service.create_transaction(
        payload(occurred_at="2020-03-04T00:00:00+07:00"), actor=ACTOR
    )["transaction"]

    corrected = service.correct_transaction(
        original["id"],
        {
            "idempotency_key": "txn-backdate-correction-01",
            "expected_version": 1,
            "occurred_at": "2019-12-31T23:59:00+07:00",
            "reason": "Tanggal pada bukti bank dikonfirmasi",
        },
        actor=ACTOR,
    )["transaction"]

    assert corrected["occurred_at"] == "2019-12-31T16:59:00+00:00"


@pytest.mark.parametrize("occurred_at", ["2999-01-01T00:00:00+07:00"])
def test_create_accepts_future_business_instants(occurred_at):
    service, _ = make_service()
    created = service.create_transaction(payload(occurred_at=occurred_at), actor=ACTOR)["transaction"]
    assert created["occurred_at"] == "2998-12-31T17:00:00+00:00"


def test_correction_accepts_future_business_instant():
    service, _ = make_service()
    original = service.create_transaction(payload(), actor=ACTOR)["transaction"]
    corrected = service.correct_transaction(
        original["id"],
        {
            "idempotency_key": "txn-future-correction-01",
            "expected_version": 1,
            "occurred_at": "2999-01-01T00:00:00+07:00",
            "reason": "Tanggal sesuai bukti admin",
        },
        actor=ACTOR,
    )["transaction"]
    assert corrected["occurred_at"] == "2998-12-31T17:00:00+00:00"


def test_reversal_after_correction_closes_linear_revision_chain():
    service, _ = make_service()
    original = service.create_transaction(payload(), actor=ACTOR)["transaction"]
    corrected = service.correct_transaction(
        original["id"],
        {
            "idempotency_key": "txn-correct-then-reverse-0001",
            "expected_version": 1,
            "reason": "Nominal diperbaiki",
            "amount": 1_250_000,
        },
        actor=ACTOR,
    )["transaction"]

    reversed_result = service.reverse_transaction(
        original["id"],
        {
            "idempotency_key": "txn-correct-then-reverse-0002",
            "expected_version": corrected["version"],
            "reason": "Transaksi dibatalkan",
        },
        actor=ACTOR,
    )["transaction"]
    view = service.get_transaction(original["id"])

    assert reversed_result["version"] == 3
    assert [item["status"] for item in view["history"]] == ["posted", "correction", "reversal"]
    assert view["effective"] is None
    assert service.list_effective_transactions() == []


def test_reversal_preserves_history_and_excludes_transaction_from_effective_list():
    service, _ = make_service()
    original = service.create_transaction(payload(), actor=ACTOR)["transaction"]

    reversed_result = service.reverse_transaction(
        original["id"],
        {
            "idempotency_key": "txn-reverse-0000001",
            "expected_version": 1,
            "reason": "Pembayaran dibatalkan bank",
        },
        actor=ACTOR,
    )["transaction"]
    view = service.get_transaction(original["id"])

    assert reversed_result["status"] == "reversal"
    assert reversed_result["reversal_of_id"] == original["id"]
    assert view["effective"] is None
    assert view["reversed"] is True
    assert service.list_effective_transactions() == []
    with pytest.raises(FinanceConflict, match="already reversed"):
        service.reverse_transaction(
            original["id"],
            {
                "idempotency_key": "txn-reverse-0000002",
                "expected_version": 2,
                "reason": "Tidak boleh dua kali",
            },
            actor=ACTOR,
        )


def test_optimistic_concurrency_allows_exactly_one_correction():
    service, _ = make_service()
    original = service.create_transaction(payload(), actor=ACTOR)["transaction"]

    def correct(index):
        return service.correct_transaction(
            original["id"],
            {
                "idempotency_key": f"txn-concurrent-{index:08d}",
                "expected_version": 1,
                "amount": 1_000_000 + index,
                "description": f"Koreksi {index}",
                "reason": "Uji optimistic concurrency",
            },
            actor=ACTOR,
        )

    with ThreadPoolExecutor(max_workers=2) as executor:
        futures = [executor.submit(correct, index) for index in (1, 2)]
    successes = [future.result() for future in futures if future.exception() is None]
    failures = [future.exception() for future in futures if future.exception() is not None]

    assert len(successes) == 1
    assert len(failures) == 1
    assert isinstance(failures[0], FinanceConflict)
    assert "version" in str(failures[0])


@pytest.mark.parametrize(
    "changes, error",
    [
        ({"project_id": "Alpha"}, "project_id"),
        ({"amount": True}, "amount"),
        ({"currency": "USD"}, "currency"),
        ({"scope": "office"}, "project_id"),
        ({"unknown": "field"}, "unknown field"),
    ],
)
def test_create_validation_is_strict(changes, error):
    service, _ = make_service()

    with pytest.raises(FinanceValidationError, match=error):
        service.create_transaction(payload(**changes), actor=ACTOR)
