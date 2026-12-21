#!/usr/bin/env python3
"""Build the path-isolated Hollawall /presensi release with immutable provenance."""

from __future__ import annotations

import argparse
import shutil
import sys
from pathlib import Path

if __package__ in {None, ""}:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import release_manifest


ROOT = Path(__file__).resolve().parents[1]
TEMPLATE = ROOT / "deploy" / "rumahweb-presensi"
OUTPUT = ROOT / "artifacts" / "rumahweb-presensi-release"
BRAND_LOGOS = {
    "hollawall-logo.png": ROOT / "dashboard" / "src" / "assets" / "hollawall-logo.png",
    "hojja-logo.png": ROOT / "dashboard" / "src" / "assets" / "hojja-logo.png",
    "texturin-logo.png": ROOT / "dashboard" / "src" / "assets" / "texturin-logo.png",
}


def build_release(*, output: Path, provenance_path: Path, artifact_revision: str) -> Path:
    if output.exists():
        release_manifest.remove_generated_tree(output)
    presensi = output / "presensi"
    shutil.copytree(TEMPLATE, presensi)
    brand = presensi / "brand"
    brand.mkdir()
    for filename, source in BRAND_LOGOS.items():
        shutil.copy2(source, brand / filename)
    required = {
        "api/login.php",
        "api/logout.php",
        "api/outbox-claim.php",
        "api/outbox-ack.php",
        "api/bootstrap.php",
        "api/session.php",
        "api/destinations.php",
        "api/status.php",
        "api/submit.php",
        "presensi/index.php",
        "assets/presensi.js",
        "assets/presensi.css",
    }
    missing = sorted(path for path in required if not (presensi / path).is_file())
    if missing:
        raise RuntimeError(f"required presensi release files missing: {missing}")
    forbidden = {"events.json", "rate-limits.json", ".hollawall-presensi.php"}
    for path in presensi.rglob("*"):
        if path.name in forbidden:
            raise RuntimeError(f"runtime data leaked into release: {path}")
    provenance = release_manifest.load_provenance(provenance_path)
    manifest = release_manifest.build_manifest(
        component="rumahweb-presensi",
        payload_root=presensi,
        provenance=provenance,
        artifact_revision=artifact_revision,
    )
    release_manifest.write_manifest(presensi / "release-manifest.json", manifest)
    release_manifest.write_sha256sums(presensi / "SHA256SUMS", manifest)

    # Keep the historical artifact name for existing QA readers; deployment uses
    # the canonical /presensi tree and the separate redirect release.
    legacy_name = output / "absen"
    shutil.copytree(presensi, legacy_name)
    # Historical QA/integration consumers may still read the old artifact tree,
    # but the redirect path must not advertise a second active release identity.
    (legacy_name / "release-manifest.json").unlink(missing_ok=True)
    (legacy_name / "SHA256SUMS").unlink(missing_ok=True)
    legacy = output / "legacy"
    shutil.copytree(ROOT / "deploy" / "rumahweb-presensi-legacy", legacy)
    return output


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=OUTPUT)
    parser.add_argument("--provenance", type=Path, required=True)
    parser.add_argument("--artifact-revision", required=True)
    args = parser.parse_args()
    print(build_release(output=args.output, provenance_path=args.provenance, artifact_revision=args.artifact_revision))


if __name__ == "__main__":
    main()
