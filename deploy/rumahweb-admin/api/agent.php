<?php
declare(strict_types=1);

const AG_ADMIN_PATH = '/admin/';
const AG_SESSION_LIFETIME = 2592000;
const AG_SESSION_RENEW_AFTER = 86400;
const AG_SESSION_ABSOLUTE_LIFETIME = 604800;
const AG_MAX_REQUEST_BYTES = 32768;
const AG_MAX_RESPONSE_BYTES = 8388608;
const AG_UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

// action => [upstream path, whether it takes an id, allowed body fields]
const AG_READS = [
    'state' => ['/state', false],
    'conversation' => ['/conversations/{id}', true],
    'run' => ['/runs/{id}', true],
    'file' => ['/runs/{id}/files/{position}', true],
];
const AG_WRITES = [
    'start' => ['/runs', false, ['conversation_id', 'prompt']],
    'stop' => ['/runs/{id}/stop', true, []],
    'confirm' => ['/runs/{id}/confirm', true, ['confirmation']],
    'cancel' => ['/runs/{id}/cancel', true, []],
    'retry' => ['/runs/{id}/retry', true, []],
    'conversation-delete' => ['/conversations/{id}/delete', true, []],
    'memory-delete' => ['/memories/{id}/delete', true, []],
    'provider-check' => ['/providers/check', false, ['id', 'base_url', 'api_type', 'api_key', 'model']],
    'provider-save' => ['/providers', false, ['id', 'name', 'prefix', 'base_url', 'api_type', 'api_key', 'model']],
    'provider-activate' => ['/providers/{id}/activate', true, ['model']],
    'provider-delete' => ['/providers/{id}/delete', true, []],
];

function ag_error(int $status, string $code, string $message): never
{
    http_response_code($status);
    header('Content-Type: application/json; charset=UTF-8');
    header('Cache-Control: no-store, private');
    echo json_encode(['error' => ['code' => $code, 'message' => $message]], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}

function ag_header(string $name): string
{
    return trim((string) ($_SERVER['HTTP_' . strtoupper(str_replace('-', '_', $name))] ?? ''));
}

function ag_session(string $accountRoot): void
{
    $realAccountRoot = realpath($accountRoot);
    $sessionPath = $accountRoot . '/.hollawall-admin-sessions';
    if ($realAccountRoot === false || is_link($sessionPath)) {
        ag_error(503, 'session_storage_unavailable', 'Agent sedang tidak tersedia.');
    }
    if (!file_exists($sessionPath) && !mkdir($sessionPath, 0700, false)) {
        ag_error(503, 'session_storage_unavailable', 'Agent sedang tidak tersedia.');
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
        ag_error(503, 'session_storage_insecure', 'Agent sedang tidak tersedia.');
    }
    if (session_name('hollawall_admin') === false
        || ini_set('session.use_strict_mode', '1') === false
        || ini_set('session.use_only_cookies', '1') === false
        || ini_set('session.gc_maxlifetime', (string) AG_SESSION_LIFETIME) === false
        || session_save_path($realSessionPath) === false
        || session_save_path() !== $realSessionPath
        || !session_set_cookie_params([
            'lifetime' => AG_SESSION_LIFETIME,
            'path' => AG_ADMIN_PATH,
            'secure' => true,
            'httponly' => true,
            'samesite' => 'Strict',
        ])) {
        ag_error(503, 'session_configuration_unavailable', 'Agent sedang tidak tersedia.');
    }
    if (!session_start()) {
        ag_error(503, 'session_start_failed', 'Agent sedang tidak tersedia.');
    }
    if (empty($_SESSION['hollawall_admin_user'])) {
        ag_error(401, 'authentication_required', 'Masuk dulu ke dashboard.');
    }
    $now = time();
    if ((isset($_SESSION['last_seen']) && $now - (int) $_SESSION['last_seen'] > AG_SESSION_LIFETIME)
        || !isset($_SESSION['authenticated_at'])
        || $now - (int) $_SESSION['authenticated_at'] > AG_SESSION_ABSOLUTE_LIFETIME) {
        $_SESSION = [];
        session_regenerate_id(true);
        ag_error(401, 'session_expired', 'Sesi berakhir. Masuk lagi ke dashboard.');
    }
    $_SESSION['last_seen'] = $now;
    if ($now - (int) ($_SESSION['cookie_renewed_at'] ?? 0) >= AG_SESSION_RENEW_AFTER) {
        $_SESSION['cookie_renewed_at'] = $now;
        setcookie(session_name(), session_id(), [
            'expires' => $now + AG_SESSION_LIFETIME,
            'path' => AG_ADMIN_PATH,
            'secure' => true,
            'httponly' => true,
            'samesite' => 'Strict',
        ]);
    }
}

/** The Agent lives next to the snapshot endpoint, so no extra server setting is needed. */
function ag_upstream(array $config): string
{
    $url = (string) ($config['upstream_snapshot_url'] ?? '');
    $parts = parse_url($url);
    if (!is_array($parts)
        || strtolower((string) ($parts['scheme'] ?? '')) !== 'https'
        || (string) ($parts['host'] ?? '') === ''
        || isset($parts['user']) || isset($parts['pass']) || isset($parts['query']) || isset($parts['fragment'])
        || rtrim((string) ($parts['path'] ?? ''), '/') !== '/api/dashboard/v1/snapshot') {
        ag_error(503, 'configuration_invalid', 'Agent sedang tidak tersedia.');
    }
    return 'https://' . $parts['host'] . (isset($parts['port']) ? ':' . $parts['port'] : '') . '/api/dashboard/v1/agent';
}

function ag_base64url(string $value): string
{
    return rtrim(strtr(base64_encode($value), '+/', '-_'), '=');
}

function ag_assertion(array $config, string $method, string $path, string $body, string $actor): string
{
    $secret = (string) ($config['dashboard_actor_assertion_secret'] ?? '');
    $audience = (string) ($config['dashboard_actor_assertion_audience'] ?? '');
    $email = strtolower(trim((string) ($config['owner_email'] ?? '')));
    if (strlen($secret) < 32 || $audience === '' || $email === '') {
        ag_error(503, 'actor_assertion_unavailable', 'Agent sedang tidak tersedia.');
    }
    $now = time();
    $encoded = ag_base64url(json_encode([
        'actor_id' => $actor,
        'email' => $email,
        'role' => 'boss',
        'aud' => $audience,
        'method' => $method,
        'path' => $path,
        'body_sha256' => hash('sha256', $body),
        'nonce' => bin2hex(random_bytes(16)),
        'iat' => $now,
        'exp' => $now + 60,
    ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR));
    return $encoded . '.' . ag_base64url(hash_hmac('sha256', $encoded, $secret, true));
}

function ag_path(string $template, bool $needsId): string
{
    $id = is_string($_GET['id'] ?? null) ? $_GET['id'] : '';
    if ($needsId && !preg_match('/^' . AG_UUID . '$/D', $id)) {
        ag_error(422, 'invalid_identifier', 'Permintaan tidak valid.');
    }
    $position = is_string($_GET['position'] ?? null) ? $_GET['position'] : '';
    if (str_contains($template, '{position}') && !preg_match('/^\d{1,2}$/D', $position)) {
        ag_error(422, 'invalid_identifier', 'Permintaan tidak valid.');
    }
    return str_replace(['{id}', '{position}'], [$id, $position], $template);
}

function ag_write_body(array $config, array $allowed): string
{
    $origin = rtrim(ag_header('Origin'), '/');
    $expectedOrigin = rtrim((string) ($config['public_origin'] ?? ''), '/');
    if ($origin === '' || $expectedOrigin === '' || !hash_equals($expectedOrigin, $origin)
        || ag_header('Sec-Fetch-Site') !== 'same-origin') {
        ag_error(403, 'same_origin_required', 'Permintaan ditolak. Muat ulang dashboard.');
    }
    $sessionCsrf = (string) ($_SESSION['csrf'] ?? '');
    $requestCsrf = ag_header('X-CSRF-Token');
    if ($sessionCsrf === '' || $requestCsrf === '' || !hash_equals($sessionCsrf, $requestCsrf)) {
        ag_error(403, 'csrf_validation_failed', 'Sesi perlu dimuat ulang.');
    }
    if (!preg_match('/^[^\s\x00-\x1F\x7F]{16,128}$/D', ag_header('Idempotency-Key'))) {
        ag_error(422, 'idempotency_key_required', 'Permintaan tidak valid.');
    }
    if (!preg_match('/^application\/json(?:\s*;\s*charset=utf-8)?$/iD', trim((string) ($_SERVER['CONTENT_TYPE'] ?? '')))) {
        ag_error(415, 'json_required', 'Permintaan tidak valid.');
    }
    $raw = file_get_contents('php://input', false, null, 0, AG_MAX_REQUEST_BYTES + 1);
    if ($raw === false || strlen($raw) > AG_MAX_REQUEST_BYTES) {
        ag_error(413, 'request_too_large', 'Pesan terlalu panjang.');
    }
    $body = json_decode($raw, false, 4);
    if (!$body instanceof stdClass) {
        ag_error(422, 'json_object_required', 'Permintaan tidak valid.');
    }
    foreach (get_object_vars($body) as $field => $value) {
        if (!in_array((string) $field, $allowed, true) || !(is_string($value) || $value === null)) {
            ag_error(422, 'unsupported_fields', 'Permintaan tidak valid.');
        }
    }
    return json_encode($body, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
}

function ag_forward(array $config, string $method, string $url, string $body, string $actor, string $token): never
{
    $headers = [
        'Accept: application/json',
        'X-Hollawall-Proxy-Token: ' . $token,
        'X-Hollawall-Actor-Assertion: ' . ag_assertion($config, $method, (string) parse_url($url, PHP_URL_PATH), $body, $actor),
    ];
    if ($method === 'POST') {
        $headers[] = 'Content-Type: application/json';
        $headers[] = 'Idempotency-Key: ' . ag_header('Idempotency-Key');
    }
    $responseBody = '';
    $curl = curl_init($url);
    if ($curl === false) {
        ag_error(502, 'upstream_unavailable', 'Agent belum bisa dihubungi. Coba lagi sebentar.');
    }
    $options = [
        CURLOPT_RETURNTRANSFER => false,
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_CONNECTTIMEOUT => 15,
        CURLOPT_TIMEOUT => 85,
        CURLOPT_CUSTOMREQUEST => $method,
        CURLOPT_HTTPHEADER => $headers,
        CURLOPT_SSL_VERIFYPEER => true,
        CURLOPT_SSL_VERIFYHOST => 2,
        CURLOPT_WRITEFUNCTION => static function ($handle, string $chunk) use (&$responseBody): int {
            if (strlen($responseBody) + strlen($chunk) > AG_MAX_RESPONSE_BYTES) {
                return 0;
            }
            $responseBody .= $chunk;
            return strlen($chunk);
        },
    ];
    if ($method === 'POST') {
        $options[CURLOPT_POSTFIELDS] = $body;
    }
    curl_setopt_array($curl, $options);
    $executed = curl_exec($curl);
    $status = (int) curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
    $contentType = strtolower((string) curl_getinfo($curl, CURLINFO_CONTENT_TYPE));
    curl_close($curl);
    $decoded = $executed === false || !str_contains($contentType, 'application/json')
        ? null
        : json_decode($responseBody, true, 32);
    if ($status === 200 && is_array($decoded) && ($decoded['api_version'] ?? null) === 'dashboard.v1' && is_array($decoded['data'] ?? null)) {
        header('Content-Type: application/json; charset=UTF-8');
        echo $responseBody;
        exit;
    }
    $error = is_array($decoded) ? ($decoded['error'] ?? null) : null;
    if (in_array($status, [401, 403, 404, 409, 413, 422, 503], true)
        && is_array($error)
        && is_string($error['code'] ?? null)
        && is_string($error['message'] ?? null)
        && preg_match('/^[a-z][a-z0-9_]{0,63}$/D', $error['code'])
        && strlen($error['message']) <= 600) {
        // An upstream sign-in problem is a server fault here, not an expired admin session.
        ag_error($status === 401 ? 503 : $status, $error['code'], $error['message']);
    }
    if ($status === 404) {
        ag_error(503, 'agent_not_deployed', 'Server Agent belum aktif di rilis ini.');
    }
    ag_error(502, 'upstream_unavailable', 'Agent belum bisa dihubungi. Coba lagi sebentar.');
}

header('X-Robots-Tag: noindex, nofollow, noarchive');
header('X-Content-Type-Options: nosniff');
header('Cache-Control: no-store, private');

$method = (string) ($_SERVER['REQUEST_METHOD'] ?? '');
if (!in_array($method, ['GET', 'POST'], true)) {
    header('Allow: GET, POST');
    ag_error(405, 'method_not_allowed', 'GET or POST required.');
}
$accountRoot = dirname(__DIR__, 3);
ag_session($accountRoot);
$configPath = getenv('HOLLAWALL_ADMIN_CONFIG') ?: $accountRoot . '/.hollawall-admin.php';
$config = is_file($configPath) ? require $configPath : null;
if (!is_array($config)) {
    ag_error(503, 'configuration_unavailable', 'Agent sedang tidak tersedia.');
}
$owner = (string) ($config['username'] ?? '');
if ($owner === '' || !hash_equals($owner, (string) $_SESSION['hollawall_admin_user'])) {
    ag_error(403, 'owner_required', 'Hanya admin yang bisa memakai Agent.');
}
$token = (string) ($config['proxy_token'] ?? '');
if (!preg_match('/^[^\x00-\x1F\x7F]{16,512}$/D', $token)) {
    ag_error(503, 'configuration_invalid', 'Agent sedang tidak tersedia.');
}
$upstream = ag_upstream($config);
$action = is_string($_GET['action'] ?? null) ? $_GET['action'] : '';
$routes = $method === 'GET' ? AG_READS : AG_WRITES;
if (!isset($routes[$action])) {
    ag_error(400, 'invalid_action', 'Permintaan tidak valid.');
}
$path = ag_path($routes[$action][0], $routes[$action][1]);
$body = $method === 'POST' ? ag_write_body($config, $routes[$action][2]) : '';
session_write_close();
ag_forward($config, $method, $upstream . $path, $body, $owner, $token);
