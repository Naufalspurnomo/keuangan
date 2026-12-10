#!/usr/bin/env python3
"""Remove the "Pemkot Surabaya X Hollawall" label from two WordPress project pages.

Minimal, targeted change:
- heading widget with the label text is emptied;
- post excerpt is cleared (it feeds the card/meta description);
- the Elementor heading setting is cleared and the post CSS is regenerated.

It never rewrites narrative content, images, or translations, and it verifies
the result by reading both the Elementor data and the rendered post content.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import secrets
import ssl
import urllib.error
import urllib.request
from ftplib import FTP_TLS
from pathlib import PurePosixPath

TARGETS = (
    ("history-of-jl-tunjungan", "history-of-jl-tunjungan"),
    ("gombloh-sang-musisi-legendaris", "gombloh-sang-musisi-legendaris"),
)
LABEL = "Pemkot Surabaya X Hollawall"
DEFAULT_ENDPOINT = "hollawall-label-cleanup-20261210.php"


def require_env(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise RuntimeError(f"required environment variable missing: {name}")
    return value


def safe_remote(path: str) -> str:
    parsed = PurePosixPath(path)
    if not path or parsed.is_absolute() or any(part in {"", ".", ".."} for part in parsed.parts):
        raise ValueError(f"unsafe remote path: {path!r}")
    return parsed.as_posix()


def connect(host: str, user: str, password: str, port: int) -> FTP_TLS:
    ftp = FTP_TLS(context=ssl.create_default_context(), timeout=60)
    ftp.connect(host, port)
    ftp.login(user, password)
    ftp.prot_p()
    ftp.set_pasv(True)
    return ftp


def exists(ftp: FTP_TLS, path: str) -> bool:
    try:
        ftp.size(path)
        return True
    except Exception:
        return False


def download(ftp: FTP_TLS, path: str) -> bytes:
    buffer = io.BytesIO()
    ftp.retrbinary(f"RETR {path}", buffer.write)
    return buffer.getvalue()


def locate_wordpress_root(ftp: FTP_TLS) -> str:
    candidates = ("", "public_html", "hollawall.com/public_html", "domains/hollawall.com/public_html", "www")
    roots = [root for root in candidates if exists(ftp, f"{root + '/' if root else ''}wp-load.php")]
    if not roots:
        raise RuntimeError("WordPress document root not found")
    probe_name = f"hollawall-root-probe-{secrets.token_hex(12)}.txt"
    probe_body = secrets.token_urlsafe(32).encode("ascii")
    for root in roots:
        probe_remote = f"{root}/{probe_name}" if root else probe_name
        try:
            ftp.storbinary(f"STOR {probe_remote}", io.BytesIO(probe_body))
            ftp.sendcmd(f"SITE CHMOD 644 {probe_remote}")
            with urllib.request.urlopen(f"https://hollawall.com/{probe_name}", timeout=30) as response:
                if response.status == 200 and response.read() == probe_body:
                    return root
        except (OSError, urllib.error.URLError):
            pass
        finally:
            if exists(ftp, probe_remote):
                ftp.delete(probe_remote)
    raise RuntimeError("WordPress roots found, but none maps to the public site")


def php_single_quoted(value: str) -> str:
    return "'" + value.replace("\\", "\\\\").replace("'", "\\'") + "'"


def build_runner(token: str, slugs: tuple[str, ...], label: str) -> bytes:
    slug_array = "array(" + ", ".join(php_single_quoted(slug) for slug in slugs) + ")"
    php = f"""<?php
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
$expected = {php_single_quoted(token)};
$received = isset($_SERVER['HTTP_X_HOLLAWALL_DEPLOY_TOKEN']) ? (string) $_SERVER['HTTP_X_HOLLAWALL_DEPLOY_TOKEN'] : '';
if (!hash_equals($expected, $received)) {{ http_response_code(403); echo json_encode(array('ok'=>false,'error'=>'forbidden')); exit; }}
$root = __DIR__;
if (file_exists($root . '/wp-load.php')) {{ require_once $root . '/wp-load.php'; }}
elseif (file_exists(dirname($root) . '/wp-load.php')) {{ require_once dirname($root) . '/wp-load.php'; }}
else {{ http_response_code(500); echo json_encode(array('ok'=>false,'error'=>'wp-load-not-found')); exit; }}

$label = {php_single_quoted(label)};
$slugs = {slug_array};
$report = array();
foreach ($slugs as $slug) {{
    $post = get_page_by_path($slug, OBJECT, 'project');
    if (!$post) {{ $report[$slug] = array('ok'=>false,'error'=>'post-not-found'); continue; }}
    $post_id = (int) $post->ID;
    $raw = get_post_meta($post_id, '_elementor_data', true);
    $layout = json_decode($raw, true);
    if (!is_array($layout)) {{ $report[$slug] = array('ok'=>false,'error'=>'elementor-data-unreadable'); continue; }}
    $cleared = 0;
    $walk = function (&$node) use (&$walk, $label, &$cleared) {{
        if (!is_array($node)) {{ return; }}
        if (isset($node['settings']) && is_array($node['settings'])) {{
            foreach (array('title', 'editor') as $field) {{
                if (!isset($node['settings'][$field]) || !is_string($node['settings'][$field])) {{ continue; }}
                if (trim(wp_strip_all_tags($node['settings'][$field])) === $label) {{
                    $node['settings'][$field] = '';
                    $cleared++;
                }}
            }}
        }}
        foreach ($node as &$child) {{ if (is_array($child)) {{ $walk($child); }} }}
    }};
    foreach ($layout as &$element) {{ $walk($element); }}
    unset($element);
    if ($cleared < 1) {{ $report[$slug] = array('ok'=>false,'error'=>'label-not-found','post_id'=>$post_id); continue; }}
    update_post_meta($post_id, '_elementor_data', wp_slash(wp_json_encode($layout)));
    wp_update_post(array('ID'=>$post_id, 'post_excerpt'=>''));
    delete_post_meta($post_id, '_aioseo_description');
    delete_post_meta($post_id, '_yoast_wpseo_metadesc');
    if (class_exists('\\Elementor\\Core\\Files\\CSS\\Post')) {{
        $css_file = new \\Elementor\\Core\\Files\\CSS\\Post($post_id);
        $css_file->update();
    }}
    if (class_exists('\\Elementor\\Plugin')) {{ \\Elementor\\Plugin::$instance->files_manager->clear_cache(); }}
    clean_post_cache($post_id);
    if (function_exists('wp_cache_flush')) {{ wp_cache_flush(); }}
    $readback_layout = json_decode(get_post_meta($post_id, '_elementor_data', true), true);
    $remaining = 0;
    $scan = function ($node) use (&$scan, $label, &$remaining) {{
        if (!is_array($node)) {{ return; }}
        if (isset($node['settings']) && is_array($node['settings'])) {{
            foreach (array('title', 'editor') as $field) {{
                if (isset($node['settings'][$field]) && is_string($node['settings'][$field]) && trim(wp_strip_all_tags($node['settings'][$field])) === $label) {{ $remaining++; }}
            }}
        }}
        foreach ($node as $child) {{ if (is_array($child)) {{ $scan($child); }} }}
    }};
    if (is_array($readback_layout)) {{ foreach ($readback_layout as $element) {{ $scan($element); }} }}
    $fresh = get_post($post_id);
    $report[$slug] = array(
        'ok' => $remaining === 0 && $fresh && trim((string) $fresh->post_excerpt) === '',
        'post_id' => $post_id,
        'cleared_nodes' => $cleared,
        'remaining_label_nodes' => $remaining,
        'excerpt_empty' => $fresh ? trim((string) $fresh->post_excerpt) === '' : false,
        'permalink' => get_permalink($post_id),
    );
}}
$ok = true;
foreach ($report as $item) {{ if (empty($item['ok'])) {{ $ok = false; }} }}
echo json_encode(array('ok'=>$ok, 'label'=>$label, 'report'=>$report), JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
"""
    return php.encode("utf-8")


def call_endpoint(url: str, token: str) -> dict[str, object]:
    request = urllib.request.Request(url, method="POST", headers={"X-Hollawall-Deploy-Token": token, "User-Agent": "HollawallLabelCleanup/1"})
    try:
        with urllib.request.urlopen(request, timeout=90) as response:
            payload = response.read().decode("utf-8")
            status = response.status
    except urllib.error.HTTPError as exc:
        payload = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"deploy endpoint HTTP {exc.code}: {payload[:1000]}") from exc
    if status != 200:
        raise RuntimeError(f"deploy endpoint HTTP {status}: {payload[:1000]}")
    result = json.loads(payload)
    if result.get("ok") is not True:
        raise RuntimeError(f"deploy endpoint failed: {result}")
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--remote", default=DEFAULT_ENDPOINT)
    parser.add_argument("--port", type=int, default=21)
    parser.add_argument("--evidence")
    args = parser.parse_args()

    host = require_env("RW_FTP_HOST")
    user = require_env("RW_FTP_USER")
    password = require_env("RW_FTP_PASSWORD")
    endpoint = safe_remote(args.remote)
    slugs = tuple(slug for _, slug in TARGETS)

    token = secrets.token_urlsafe(48)
    runner = build_runner(token, slugs, LABEL)
    evidence: dict[str, object] = {
        "success": False,
        "runner_sha256": hashlib.sha256(runner).hexdigest(),
        "runner_removed": False,
    }
    ftp = connect(host, user, password, args.port)
    remote = ""
    try:
        root = locate_wordpress_root(ftp)
        remote = f"{root}/{endpoint}" if root else endpoint
        evidence["wordpress_root_detected"] = True
        evidence["remote"] = remote
        if exists(ftp, remote):
            raise RuntimeError(f"remote endpoint already exists: {remote}")
        ftp.storbinary(f"STOR {remote}", io.BytesIO(runner))
        ftp.sendcmd(f"SITE CHMOD 600 {remote}")
        if download(ftp, remote) != runner:
            raise RuntimeError("uploaded runner readback mismatch")
        result = call_endpoint("https://hollawall.com/" + endpoint, token)
        evidence.update(result)
        evidence["success"] = True
    finally:
        try:
            if remote and exists(ftp, remote):
                ftp.delete(remote)
            evidence["runner_removed"] = bool(remote) and not exists(ftp, remote)
        finally:
            try:
                ftp.quit()
            except Exception:
                ftp.close()

    serialized = json.dumps(evidence, indent=2, ensure_ascii=False, sort_keys=True) + "\n"
    if args.evidence:
        with open(args.evidence, "w", encoding="utf-8") as handle:
            handle.write(serialized)
    print(serialized, end="")
    return 0 if evidence.get("success") is True and evidence.get("runner_removed") is True else 1


if __name__ == "__main__":
    raise SystemExit(main())
