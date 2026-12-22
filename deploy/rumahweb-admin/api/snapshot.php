<?php
declare(strict_types=1);

const ADMIN_PATH = '/admin/';
const SESSION_LIFETIME = 2592000;
const SESSION_RENEW_AFTER = 86400;
const SESSION_ABSOLUTE_LIFETIME = 604800;

function json_error(int $status, string $code, string $message): void
{
    http_response_code($status);
    header('Content-Type: application/json; charset=UTF-8');
    header('Cache-Control: no-store');
    echo json_encode(['error' => ['code' => $code, 'message' => $message]], JSON_UNESCAPED_SLASHES);
    exit;
}

function base64url(string $value): string
{
    return rtrim(strtr(base64_encode($value), '+/', '-_'), '=');
}

function actor_assertion(array $config, string $path, string $actor): string
{
    $secret = (string) ($config['dashboard_actor_assertion_secret'] ?? '');
    $audience = (string) ($config['dashboard_actor_assertion_audience'] ?? '');
    $email = strtolower(trim((string) ($config['owner_email'] ?? '')));
    if (strlen($secret) < 32 || $audience === '' || $email === '') {
        json_error(503, 'actor_assertion_unavailable', 'Snapshot unavailable.');
    }
    $now = time();
    $claims = [
        'actor_id' => $actor,
        'email' => $email,
        'role' => 'boss',
        'aud' => $audience,
        'method' => 'GET',
        'path' => $path,
        'body_sha256' => hash('sha256', ''),
        'nonce' => bin2hex(random_bytes(16)),
        'iat' => $now,
        'exp' => $now + 60,
    ];
    $encoded = base64url((string) json_encode($claims, JSON_UNESCAPED_SLASHES));
    return $encoded . '.' . base64url(hash_hmac('sha256', $encoded, $secret, true));
}

header('X-Robots-Tag: noindex, nofollow, noarchive');
header('X-Content-Type-Options: nosniff');
header('Cache-Control: no-store, private');

if ($_SERVER['REQUEST_METHOD'] !== 'GET') {
    header('Allow: GET');
    json_error(405, 'method_not_allowed', 'Read-only endpoint.');
}

$accountRoot = dirname(__DIR__, 3);
$realAccountRoot = realpath($accountRoot);
$sessionPath = $accountRoot . '/.hollawall-admin-sessions';
if ($realAccountRoot === false || is_link($sessionPath)) {
    json_error(503, 'session_storage_unavailable', 'Snapshot unavailable.');
}
if (!file_exists($sessionPath) && !mkdir($sessionPath, 0700, false)) {
    json_error(503, 'session_storage_unavailable', 'Snapshot unavailable.');
}
clearstatcache(true, $sessionPath);
$realSessionPath = realpath($sessionPath);
if (!is_dir($sessionPath)
    || is_link($sessionPath)
    || $realSessionPath === false
    || dirname($realSessionPath) !== $realAccountRoot
    || fileowner($realSessionPath) !== fileowner($realAccountRoot)
    || ((int) fileperms($realSessionPath) & 0777) !== 0700
    || !is_writable($realSessionPath)) {
    json_error(503, 'session_storage_insecure', 'Snapshot unavailable.');
}
$sessionPath = $realSessionPath;
if (session_name('hollawall_admin') === false
    || ini_set('session.use_strict_mode', '1') === false
    || ini_set('session.use_only_cookies', '1') === false
    || ini_set('session.gc_maxlifetime', (string) SESSION_LIFETIME) === false
    || session_save_path($sessionPath) === false
    || session_save_path() !== $sessionPath
    || !session_set_cookie_params(['lifetime' => SESSION_LIFETIME, 'path' => ADMIN_PATH, 'secure' => true, 'httponly' => true, 'samesite' => 'Strict'])) {
    json_error(503, 'session_configuration_unavailable', 'Snapshot unavailable.');
}
if (!session_start()) {
    json_error(503, 'session_start_failed', 'Snapshot unavailable.');
}
if (empty($_SESSION['hollawall_admin_user'])) {
    json_error(401, 'authentication_required', 'Sign in required.');
}
$now = time();
if (isset($_SESSION['last_seen']) && $now - (int) $_SESSION['last_seen'] > SESSION_LIFETIME) {
    $_SESSION = [];
    session_regenerate_id(true);
    json_error(401, 'session_expired', 'Sign in required.');
}
if (!isset($_SESSION['authenticated_at']) || $now - (int) $_SESSION['authenticated_at'] > SESSION_ABSOLUTE_LIFETIME) {
    $_SESSION = [];
    session_regenerate_id(true);
    json_error(401, 'session_expired', 'Sign in required.');
}
$_SESSION['last_seen'] = $now;
if ($now - (int) ($_SESSION['cookie_renewed_at'] ?? 0) >= SESSION_RENEW_AFTER) {
    $_SESSION['cookie_renewed_at'] = $now;
    setcookie(session_name(), session_id(), ['expires' => $now + SESSION_LIFETIME, 'path' => ADMIN_PATH, 'secure' => true, 'httponly' => true, 'samesite' => 'Strict']);
}

$configPath = getenv('HOLLAWALL_ADMIN_CONFIG') ?: dirname(__DIR__, 3) . '/.hollawall-admin.php';
if (!is_file($configPath)) {
    json_error(503, 'configuration_unavailable', 'Snapshot unavailable.');
}
$config = require $configPath;
$upstream = (string) ($config['upstream_snapshot_url'] ?? '');
$token = (string) ($config['proxy_token'] ?? '');
if (strpos($upstream, 'https://') !== 0 || $token === '') {
    json_error(503, 'configuration_invalid', 'Snapshot unavailable.');
}
// Release the per-session file lock before the bounded upstream request. Without
// this, one slow snapshot blocks write-session.php and every authenticated API
// call sharing the same PHP session cookie.
session_write_close();

$upstreamPath = (string) (parse_url($upstream, PHP_URL_PATH) ?: '');
$actor = strtolower(trim((string) $_SESSION['hollawall_admin_user']));
$headers = [
    'Accept: application/json',
    'X-Hollawall-Proxy-Token: ' . $token,
    'X-Hollawall-Actor-Assertion: ' . actor_assertion($config, $upstreamPath, $actor),
];
$ifNoneMatch = trim((string) ($_SERVER['HTTP_IF_NONE_MATCH'] ?? ''));
if ($ifNoneMatch !== '' && preg_match('/^(?:W\\/)?"[^"\\r\\n]+"(?:\\s*,\\s*(?:W\\/)?"[^"\\r\\n]+")*$/', $ifNoneMatch)) {
    $headers[] = 'If-None-Match: ' . $ifNoneMatch;
}

$upstreamEtag = '';
$curl = curl_init($upstream);
$curl_options = [
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_FOLLOWLOCATION => false,
    CURLOPT_CONNECTTIMEOUT => 12,
    // Live snapshot reads may wake a cold Koyeb worker and fetch authoritative
    // Google Sheets data. Keep the read window aligned with the bounded write
    // proxies so a healthy upstream is not misreported as unavailable.
    CURLOPT_TIMEOUT => 75,
    CURLOPT_HTTPHEADER => $headers,
    CURLOPT_HEADERFUNCTION => static function ($curl_handle, string $header_line) use (&$upstreamEtag): int {
        unset($curl_handle);
        if (stripos($header_line, 'ETag:') === 0) {
            $candidate = trim(substr($header_line, strlen('ETag:')));
            if (preg_match('/^(?:W\\/)?"[^"\\r\\n]+"$/', $candidate)) {
                $upstreamEtag = $candidate;
            }
        }
        return strlen($header_line);
    },
    CURLOPT_SSL_VERIFYPEER => true,
    CURLOPT_SSL_VERIFYHOST => 2,
];
if (!curl_setopt_array($curl, $curl_options)) {
    curl_close($curl);
    json_error(502, 'upstream_unavailable', 'Snapshot unavailable.');
}
$body = curl_exec($curl);
$status = (int) curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
$contentType = (string) curl_getinfo($curl, CURLINFO_CONTENT_TYPE);
$failed = $body === false;
curl_close($curl);

if ($failed || !in_array($status, [200, 304], true)
    || ($status === 200 && strpos(strtolower($contentType), 'application/json') === false)
    || ($status === 304 && $upstreamEtag === '')) {
    json_error(502, 'upstream_unavailable', 'Snapshot unavailable.');
}

if ($upstreamEtag !== '') {
    header('ETag: ' . $upstreamEtag);
}
if ($status === 304) {
    http_response_code(304);
    exit;
}

$decoded = json_decode((string) $body, true);
if (!is_array($decoded) || ($decoded['version'] ?? null) !== 'dashboard.snapshot.v1') {
    json_error(502, 'invalid_upstream_response', 'Snapshot unavailable.');
}

http_response_code(200);
header('Content-Type: application/json; charset=UTF-8');
$encodedBody = json_encode($decoded, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
$acceptEncoding = strtolower((string) ($_SERVER['HTTP_ACCEPT_ENCODING'] ?? ''));
if ($encodedBody !== false && strlen($encodedBody) > 1024 && str_contains($acceptEncoding, 'gzip')) {
    header('Content-Encoding: gzip');
    echo gzencode($encodedBody, 6);
} else {
    echo $encodedBody === false ? '' : $encodedBody;
}