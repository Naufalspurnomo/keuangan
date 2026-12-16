<?php
declare(strict_types=1);
require __DIR__ . '/presensi-common.php';

presensi_require_method('POST');
presensi_require_same_origin();
presensi_public_session();
$csrf = (string) ($_POST['csrf'] ?? '');
if ($csrf === '' || !hash_equals((string) ($_SESSION['presensi_csrf'] ?? ''), $csrf)) {
    presensi_error(403, 'authentication_failed', 'Nama pegawai tidak valid. Periksa nama dengan admin.');
}
$name = trim((string) preg_replace('/\s+/u', ' ', (string) ($_POST['name'] ?? '')));
$normalizedName = presensi_normalize_employee_name($name);
if ($name === '' || strlen($name) > 100 || preg_match('/\p{C}/u', $name)) {
    presensi_error(401, 'authentication_failed', 'Nama pegawai tidak valid. Periksa nama dengan admin.');
}
$config = presensi_config();
$paths = presensi_store_paths();
$keys = presensi_login_keys($name);
$retryAfter = presensi_login_locked($paths, $keys);
if ($retryAfter > 0) {
    header('Retry-After: ' . $retryAfter);
    presensi_error(429, 'authentication_failed', 'Nama pegawai tidak valid. Periksa nama dengan admin. Coba lagi nanti.');
}

$authenticated = null;
[$directory] = presensi_directory($paths, $config['employees']);
foreach ($directory as $employee) {
    $candidateName = presensi_normalize_employee_name((string) $employee['name']);
    if (hash_equals($candidateName, $normalizedName)) $authenticated = $employee;
}
if ($authenticated === null || !$authenticated['active']) {
    $retryAfter = presensi_login_attempts($paths, $keys, false);
    if ($retryAfter > 0) header('Retry-After: ' . $retryAfter);
    presensi_error($retryAfter > 0 ? 429 : 401, 'authentication_failed', 'Nama pegawai tidak valid. Periksa nama dengan admin.' . ($retryAfter > 0 ? ' Coba lagi nanti.' : ''));
}
presensi_login_attempts($paths, $keys, true);
if (!session_regenerate_id(true)) {
    presensi_error(503, 'authentication_unavailable', 'Masuk belum dapat diproses.');
}
$now = time();
$_SESSION['presensi_employee_id'] = (string) $authenticated['id'];
$_SESSION['presensi_revision'] = $authenticated['revision'];
$_SESSION['presensi_employee_name'] = (string) $authenticated['name'];
$_SESSION['presensi_authenticated_at'] = $now;
$_SESSION['presensi_last_seen'] = $now;
$_SESSION['presensi_csrf'] = bin2hex(random_bytes(24));
$_SESSION['presensi_recovery_key'] = bin2hex(random_bytes(32));
unset($_SESSION['capture_token_hash'], $_SESSION['capture_token_expires']);
presensi_json_response(200, [
    'version' => 'presensi.login.v1',
    'success' => true,
    'employee' => ['id' => $authenticated['id'], 'name' => $authenticated['name']],
]);
