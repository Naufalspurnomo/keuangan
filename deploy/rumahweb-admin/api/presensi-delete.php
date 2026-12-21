<?php
declare(strict_types=1);
require __DIR__ . '/presensi-common.php';

presensi_require_method('POST');
presensi_require_same_origin();
presensi_admin_session();

$csrf = trim((string) ($_SERVER['HTTP_X_CSRF_TOKEN'] ?? $_POST['csrf'] ?? ''));
$expectedCsrf = (string) ($_SESSION['csrf'] ?? '');
if ($csrf === '' || $expectedCsrf === '' || !hash_equals($expectedCsrf, $csrf)) {
    presensi_error(403, 'csrf_invalid', 'Sesi admin tidak valid. Muat ulang halaman.');
}
$contentType = strtolower(trim(explode(';', (string) ($_SERVER['CONTENT_TYPE'] ?? ''))[0]));
if ($contentType !== 'application/json') {
    presensi_error(415, 'content_type_invalid', 'Content-Type tidak valid.');
}
$raw = file_get_contents('php://input');
$body = $raw === false ? null : json_decode($raw, true);
if (!is_array($body)) {
    presensi_error(422, 'payload_invalid', 'Payload tidak valid.');
}
$pairId = trim((string) ($body['pair_id'] ?? ''));
if (!preg_match('/^prs-[a-f0-9]{24}$/D', $pairId)) {
    presensi_error(422, 'pair_invalid', 'Sesi presensi tidak valid.');
}

$paths = presensi_store_paths();
$lock = presensi_lock($paths);
$deletedEvents = [];
$deletedPhotos = [];
$sentEvents = [];
try {
    $events = presensi_read_events($paths);
    $remaining = [];
    foreach ($events as $event) {
        if (!is_array($event) || !hash_equals((string) ($event['pair_id'] ?? ''), $pairId)) {
            $remaining[] = $event;
            continue;
        }
        $eventId = (string) ($event['id'] ?? '');
        if (preg_match('/^evt-[a-f0-9]{24}$/D', $eventId)) {
            $deletedEvents[] = $eventId;
        }
        $delivery = presensi_delivery($event);
        if ($delivery['status'] === 'sent') {
            $sentEvents[] = $eventId;
        }
        $photoName = (string) ($event['photo_name'] ?? '');
        if (preg_match('/^evt-[a-f0-9]{24}\.(jpg|png|webp)$/D', $photoName)) {
            $photoPath = $paths['photos'] . '/' . $photoName;
            $realPhoto = realpath($photoPath);
            if ($realPhoto !== false && dirname($realPhoto) === $paths['photos'] && is_file($realPhoto)) {
                if (@unlink($realPhoto)) $deletedPhotos[] = $photoName;
            }
        }
    }
    if (!$deletedEvents) {
        presensi_error(404, 'presensi_not_found', 'Sesi presensi tidak ditemukan.');
    }
    presensi_write_events($paths, $remaining);
} finally {
    presensi_unlock($lock);
}

presensi_json_response(200, [
    'version' => 'presensi.admin.delete.v1',
    'pair_id' => $pairId,
    'deleted_event_ids' => $deletedEvents,
    'deleted_photo_names' => $deletedPhotos,
    'sent_event_ids' => $sentEvents,
    'delivery_cancelled' => count($deletedEvents) - count($sentEvents),
]);
