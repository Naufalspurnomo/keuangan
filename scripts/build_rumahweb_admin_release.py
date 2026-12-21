#!/usr/bin/env python3
"""Build the path-isolated Rumahweb /admin release with immutable provenance."""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
from pathlib import Path

if __package__ in {None, ""}:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import release_manifest


ROOT = Path(__file__).resolve().parents[1]
DASHBOARD = ROOT / "dashboard"
TEMPLATE = ROOT / "deploy" / "rumahweb-admin"
OUTPUT = ROOT / "artifacts" / "rumahweb-admin-release"


def build_release(
    *,
    output: Path,
    provenance_path: Path,
    artifact_revision: str,
    dashboard_dist: Path | None = None,
    run_dashboard_build: bool = True,
) -> Path:
    dist = (dashboard_dist or DASHBOARD / "dist").resolve()
    if run_dashboard_build:
        env = os.environ.copy()
        env["VITE_PUBLIC_BASE"] = "/admin/"
        env["VITE_SNAPSHOT_URL"] = "/admin/api/snapshot.php"
        env["VITE_BUILD_OUT_DIR"] = str(dist)
        npm_command = "npm.cmd" if os.name == "nt" else "npm"
        subprocess.run([npm_command, "run", "build"], cwd=DASHBOARD, env=env, check=True)
    if not (dist / "index.html").is_file() or not (dist / "assets").is_dir():
        raise RuntimeError("dashboard build output is missing")

    if output.exists():
        release_manifest.remove_generated_tree(output)
    admin = output / "admin"
    shutil.copytree(TEMPLATE, admin)
    (admin / "config.example.php").unlink()
    shutil.copy2(ROOT / "deploy" / "rumahweb-presensi" / "api" / "presensi-common.php", admin / "api" / "presensi-common.php")
    shutil.copytree(dist / "assets", admin / "assets")
    brand = admin / "brand"
    brand.mkdir()
    for asset in ("hollawall-logo.png", "waves-background.svg"):
        shutil.copy2(DASHBOARD / "src" / "assets" / asset, brand / asset)

    shell = (dist / "index.html").read_text(encoding="utf-8")
    guarded = "<?php defined('HOLLAWALL_AUTHENTICATED') || exit; ?>\n" + shell
    (admin / "app-shell.php").write_text(guarded, encoding="utf-8")
    for token in ("/live-api/snapshot", 'src="/assets/', 'href="/assets/'):
        if token in guarded:
            raise RuntimeError(f"non-isolated build reference: {token}")

    manifest = release_manifest.build_manifest(
        component="rumahweb-admin",
        payload_root=admin,
        provenance=release_manifest.load_provenance(provenance_path),
        artifact_revision=artifact_revision,
    )
    release_manifest.write_manifest(admin / "release-manifest.json", manifest)
    release_manifest.write_sha256sums(admin / "SHA256SUMS", manifest)
    return output


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=OUTPUT)
    parser.add_argument("--provenance", type=Path, required=True)
    parser.add_argument("--artifact-revision", required=True)
    parser.add_argument("--dashboard-dist", type=Path)
    parser.add_argument("--skip-dashboard-build", action="store_true")
    args = parser.parse_args()
    if args.skip_dashboard_build and args.dashboard_dist is None:
        parser.error("--skip-dashboard-build requires --dashboard-dist")
    print(build_release(
        output=args.output,
        provenance_path=args.provenance,
        artifact_revision=args.artifact_revision,
        dashboard_dist=args.dashboard_dist,
        run_dashboard_build=not args.skip_dashboard_build,
    ))


if __name__ == "__main__":
    main()
