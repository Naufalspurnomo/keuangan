<?php
declare(strict_types=1);
require __DIR__ . '/presensi-common.php';

function employee_save(array $paths, array $accounts): void
{
    $path = $paths['root'] . '/employees.json';
    $temp = $path . '.' . bin2hex(random_bytes(12)) . '.tmp';
    $json = json_encode(['version' => 1, 'accounts' => $accounts], JSON_UNESCAPED_UNICODE);
    $ok = false;
    $handle = is_string($json) ? @fopen($temp, 'xb') : false;
    if ($handle) {
        $ok = chmod($temp, 0600) && fwrite($handle, $json) === strlen($json)
            && fflush($handle) && (!function_exists('fsync') || fsync($handle));
        $ok = fclose($handle) && $ok && @rename($temp, $path);
        if (!$ok) @unlink($temp);
    }
    if (!$ok) presensi_error(503, 'save_failed', 'Perubahan belum tersimpan. Coba lagi.');
}

$method = $_SERVER['REQUEST_METHOD'] ?? '';
if (!in_array($method, ['GET', 'POST'], true)) {
    header('Allow: GET, POST');
    presensi_error(405, 'method_not_allowed', 'Metode tidak diizinkan.');
}
presensi_admin_session();
$adminPath = getenv('HOLLAWALL_ADMIN_CONFIG') ?: presensi_account_root() . '/.hollawall-admin.php';
$admin = is_file($adminPath) ? require $adminPath : [];
if (empty($admin['username']) || !hash_equals((string) $admin['username'], (string) $_SESSION['hollawall_admin_user'])) {
    presensi_error(403, 'owner_required', 'Hanya pemilik yang dapat mengelola karyawan.');
}
if (empty($_SESSION['csrf'])) $_SESSION['csrf'] = bin2hex(random_bytes(32));
$csrf = $_SESSION['csrf'];
$paths = presensi_store_paths();
$configured = presensi_config()['employees'];
if ($method === 'POST') {
    presensi_require_same_origin();
    if (!hash_equals($csrf, (string) ($_SERVER['HTTP_X_CSRF_TOKEN'] ?? ''))) {
        presensi_error(403, 'csrf_invalid', 'Muat ulang daftar sebelum menyimpan.');
    }
    if (strtolower(trim(explode(';', $_SERVER['CONTENT_TYPE'] ?? '')[0])) !== 'application/json') {
        presensi_error(415, 'json_required', 'Format permintaan tidak valid.');
    }
    $raw = file_get_contents('php://input', false, null, 0, 4097);
    $input = is_string($raw) && strlen($raw) <= 4096 ? json_decode($raw, true) : null;
    $action = $input['action'] ?? null;
    if (!is_array($input) || !in_array($action, ['create', 'reset_pin', 'disable', 'enable'], true)
        || array_filter($input, static fn ($value) => !is_string($value))) {
        presensi_error(422, 'invalid_input', 'Periksa data karyawan.');
    }
    if ($action === 'create' || $action === 'reset_pin') {
        $pin = $input['pin'] ?? '';
        if (!preg_match('/^[0-9]{6,12}$/D', $pin)) {
            presensi_error(422, 'invalid_pin', 'Gunakan PIN 6–12 angka.');
        }
        $hash = password_hash($pin, PASSWORD_DEFAULT);
    }

    $lock = presensi_lock($paths);
    try {
        [$rows, $changes] = presensi_directory($paths, $configured);
        if ($action === 'create') {
            $name = trim((string) preg_replace('/\s+/u', ' ', $input['name'] ?? ''));
            $code = strtoupper(trim($input['code'] ?? ''));
            if ($name === '' || strlen($name) > 100 || preg_match('/\p{C}/u', $name)
                || !preg_match('/^[A-Z0-9][A-Z0-9-]{2,31}$/D', $code)) {
                presensi_error(422, 'invalid_employee', 'Periksa nama dan kode pegawai.');
            }
            foreach ($rows + $changes as $existing) {
                if ($existing['code'] === $code || strcasecmp($existing['name'], $name) === 0) {
                    presensi_error(409, 'duplicate', 'Nama atau kode sudah terdaftar. Periksa juga daftar nonaktif.');
                }
            }
            $id = 'staff-' . bin2hex(random_bytes(12));
            $row = ['id' => $id, 'code' => $code, 'name' => $name, 'managed' => true,
                'active' => true, 'pin_hash' => $hash];
        } else {
            $id = $input['id'] ?? '';
            $row = $rows[$id] ?? null;
            if (!$row || $row['revision'] !== ($input['revision'] ?? null)
                || $row['active'] !== ($action !== 'enable')) {
                presensi_error(409, 'stale', 'Akun sudah berubah. Muat ulang daftar karyawan.');
            }
            if ($action === 'reset_pin') {
                $row['pin_hash'] = $hash;
                $row['pin_changed'] = true;
            } else {
                $row['active'] = $action === 'enable';
            }
        }
        $row['revision'] = bin2hex(random_bytes(16));
        $row['updated_at'] = gmdate('c');
        $row['last_action'] = $action;
        $changes[$id] = $row;
        employee_save($paths, $changes);
        $rows[$id] = $row;
    } finally {
        presensi_unlock($lock);
    }
} else {
    [$rows] = presensi_directory($paths, $configured);
}

$public = [];
foreach ($rows as $row) {
    $public[] = array_intersect_key($row, array_flip(['id', 'name', 'code', 'active', 'revision']));
}
presensi_json_response(200, ['version' => 'presensi.employees.v1', 'employees' => $public, 'csrf' => $csrf]);
