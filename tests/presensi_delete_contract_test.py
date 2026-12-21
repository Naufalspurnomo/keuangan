from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
DELETE_ENDPOINT = ROOT / "deploy" / "rumahweb-admin" / "api" / "presensi-delete.php"


def test_presensi_delete_fails_closed_when_photo_removal_fails():
    source = DELETE_ENDPOINT.read_text(encoding="utf-8")

    assert "photo_delete_failed" in source
    assert "if (!@unlink($photo['path']))" in source
    assert "catch (Throwable $failure)" in source
    assert "presensi_write_events($paths, $remaining);" in source
    assert "presensi_write_events($paths, $events);" in source
