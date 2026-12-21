from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
WORKFLOW = ROOT / ".github" / "workflows" / "rumahweb-deploy.yml"
DEPLOYER = ROOT / "scripts" / "deploy_rumahweb_presensi_atomic.py"


def test_rumahweb_deploy_runs_only_after_green_main_gate_or_manual_dispatch():
    text = WORKFLOW.read_text(encoding="utf-8")

    assert 'workflows: ["Production Gate"]' in text
    assert "github.event.workflow_run.conclusion == 'success'" in text
    assert "github.event.workflow_run.head_branch == 'main'" in text
    assert "Require exact main revision" in text
    assert "fetch-depth: 2" in text
    assert "git rev-parse origin/main" in text
    assert "GITHUB_TOKEN: ${{ github.token }}" in text
    assert "api.github.com/repos/" in text
    assert "parents[0]['sha']" in text
    assert "rev-parse', 'HEAD^'" not in text


def test_rumahweb_deploy_uses_scoped_secrets_and_atomic_readback():
    text = WORKFLOW.read_text(encoding="utf-8")

    for secret in (
        "secrets.RUMAHWEB_FTP_HOST",
        "secrets.RUMAHWEB_FTP_USER",
        "secrets.RUMAHWEB_FTP_PASSWORD",
        "secrets.HOLLAWALL_DASHBOARD_ACTOR_ASSERTION_SECRET",
    ):
        assert secret in text
    assert "configure_rumahweb_admin_finance.py" in text
    assert "vars.HOLLAWALL_OWNER_EMAIL" in text
    assert "owner_email_configured" in text
    assert "project_catalog_url_configured" in text
    assert "presensi_final_readback" in text
    assert "rumahweb-finance-config.json" in text
    assert "deploy_rumahweb_presensi_atomic.py" in text
    assert "--admin-remote public_html/admin" in text
    assert "--presensi-remote public_html/presensi" in text
    assert "--legacy-remote public_html/absen" in text
    assert "--admin-only" in text
    assert "deploy_scope" in text
    assert "release-manifest.json?sha=${RELEASE_SHA}" in text
    assert "release.json?sha=${RELEASE_SHA}" not in text
    assert "staged_readback" in text
    assert "final_readback" in text
    assert "concurrency:" in text
    assert "workflow_dispatch" in text
    assert "github.event.workflow_run.conclusion == 'success'" in text
    assert "github.event.workflow_run.head_branch == 'main'" in text
    assert "OTP" not in text


def test_rumahweb_deploy_is_idempotent_when_exact_pair_is_already_live():
    text = WORKFLOW.read_text(encoding="utf-8")

    assert "Detect exact release already live" in text
    assert "id: live_state" in text
    assert "current=true" in text
    assert "steps.live_state.outputs.current != 'true'" in text
    assert "steps.live_state.outputs.current == 'true'" in text
    detector = text.split("- name: Detect exact release already live", 1)[1].split("- name: Reuse exact release already live", 1)[0]
    assert 'https://hollawall.com/${path}/release-manifest.json"' in detector
    assert "?sha=${RELEASE_SHA}" not in detector
    assert "Verify live authenticated snapshot proxy" in text
    proxy_gate = text.split("- name: Verify live authenticated snapshot proxy", 1)[1].split("- name: Verify public release identity", 1)[0]
    assert "for attempt in {1..8}" in proxy_gate
    assert "payload_match={'yes' if matched else 'no'}" in proxy_gate
    assert "authenticated_snapshot_proxy=failed" in proxy_gate
    assert "Accept: application/json" in proxy_gate
    assert "Verify public release identity" in text


def test_deployer_supports_non_mutating_credential_probe():
    text = DEPLOYER.read_text(encoding="utf-8")

    assert '"--probe-only"' in text
    assert '"remote_mutated": False' in text
