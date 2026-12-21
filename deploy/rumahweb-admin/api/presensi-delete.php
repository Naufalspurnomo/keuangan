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
$error = null;
try {
    $events = presensi_read_events($paths);
    $remaining = [];
    $targetPhotos = [];
    $targetPhotoPaths = [];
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
        if ($photoName === '') {
            continue;
        }
        if (!preg_match('/^evt-[a-f0-9]{24}\.(jpg|png|webp)$/D', $photoName)) {
            throw new PresensiStorageException(503, 'photo_delete_failed', 'Bukti presensi tidak dapat dihapus dengan aman.');
        }
        $photoPath = $paths['photos'] . '/' . $photoName;
        $realPhoto = realpath($photoPath);
        if ($realPhoto === false) {
            continue;
        }
        if (dirname($realPhoto) !== $paths['photos'] || !is_file($realPhoto)) {
            throw new PresensiStorageException(503, 'photo_delete_failed', 'Bukti presensi tidak dapat dihapus dengan aman.');
        }
        if (isset($targetPhotoPaths[$realPhoto])) {
            throw new PresensiStorageException(503, 'photo_delete_failed', 'Bukti presensi tidak dapat dihapus dengan aman.');
        }
        $photoBytes = file_get_contents($realPhoto);
        if ($photoBytes === false) {
            throw new PresensiStorageException(503, 'photo_delete_failed', 'Bukti presensi tidak dapat dihapus dengan aman.');
        }
        $targetPhotoPaths[$realPhoto] = true;
        $targetPhotos[] = ['path' => $realPhoto, 'name' => $photoName, 'bytes' => $photoBytes];
    }

    if (!$deletedEvents) {
        $error = [404, 'presensi_not_found', 'Sesi presensi tidak ditemukan.'];
    } else {
        try {
            // Remove photos first. If any removal fails, restore the earlier removals and keep events intact.
            foreach ($targetPhotos as $photo) {
                if (!@unlink($photo['path'])) {
                    throw new PresensiStorageException(503, 'photo_delete_failed', 'Bukti presensi tidak dapat dihapus dengan aman.');
                }
                $deletedPhotos[] = $photo['name'];
            }
            presensi_write_events($paths, $remaining);
            $readback = presensi_read_events($paths);
            foreach ($readback as $event) {
                if (is_array($event) && hash_equals((string) ($event['pair_id'] ?? ''), $pairId)) {
                    throw new PresensiStorageException(503, 'delete_readback_failed', 'Penghapusan presensi belum dapat diverifikasi.');
                }
            }
            foreach ($targetPhotos as $photo) {
                if (is_file($photo['path'])) {
                    throw new PresensiStorageException(503, 'photo_delete_failed', 'Bukti presensi belum terhapus.');
                }
            }
        } catch (Throwable $failure) {
            $rollbackErrors = [];
            try {
                presensi_write_events($paths, $events);
            } catch (Throwable $rollbackFailure) {
                $rollbackErrors[] = 'events';
            }
            foreach ($targetPhotos as $photo) {
                if (is_file($photo['path'])) {
                    continue;
                }
                $temporaryPhoto = $photo['path'] . '.restore-' . bin2hex(random_bytes(8));
                try {
                    $written = @file_put_contents($temporaryPhoto, $photo['bytes'], LOCK_EX);
                    if (!is_int($written) || $written !== strlen($photo['bytes']) || !@rename($temporaryPhoto, $photo['path'])) {
                        throw new RuntimeException('photo_restore_failed');
                    }
                    chmod($photo['path'], 0600);
                    if (!is_file($photo['path']) || hash_file('sha256', $photo['path']) !== hash('sha256', $photo['bytes'])) {
                        throw new RuntimeException('photo_restore_readback_failed');
                    }
                } catch (Throwable $rollbackFailure) {
                    if (is_file($temporaryPhoto)) @unlink($temporaryPhoto);
                    $rollbackErrors[] = 'photo';
                }
            }
            if ($rollbackErrors) {
                $error = [503, 'delete_rollback_failed', 'Penghapusan presensi gagal dan perlu pemeriksaan.'];
            } elseif ($failure instanceof PresensiStorageException) {
                $error = [$failure->httpStatus, $failure->publicCode, $failure->publicMessage];
            } else {
                $error = [503, 'delete_failed', 'Presensi belum dapat dihapus.'];
            }
        }
    }
} catch (Throwable $failure) {
    if ($failure instanceof PresensiStorageException) {
        $error = [$failure->httpStatus, $failure->publicCode, $failure->publicMessage];
    } else {
        $error = [503, 'delete_failed', 'Presensi belum dapat dihapus.'];
    }
} finally {
    presensi_unlock($lock);
}

if ($error !== null) {
    presensi_error($error[0], $error[1], $error[2]);
}

presensi_json_response(200, [
    'version' => 'presensi.admin.delete.v1',
    'pair_id' => $pairId,
    'deleted_event_ids' => $deletedEvents,
    'deleted_photo_names' => $deletedPhotos,
    'sent_event_ids' => $sentEvents,
    'delivery_cancelled' => count($deletedEvents) - count($sentEvents),
]);
