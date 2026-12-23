"""The dashboard compares this value literally; rewording one side hides every project summary."""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LEDGER_SOURCE = "Hollawall PostgreSQL canonical ledger"


def test_ledger_source_name_matches_between_backend_and_dashboard():
    assert LEDGER_SOURCE in (ROOT / "services/canonical_dashboard_snapshot.py").read_text(encoding="utf-8")
    assert f"'{LEDGER_SOURCE}'" in (ROOT / "dashboard/src/projectSnapshotIntegrity.ts").read_text(encoding="utf-8")
