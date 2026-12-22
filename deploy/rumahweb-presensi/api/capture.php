<?php
declare(strict_types=1);
require __DIR__ . '/presensi-common.php';
presensi_require_method('GET');
presensi_public_session();
presensi_public_employee(true);
presensi_json_response(200, [
    'csrf' => (string) $_SESSION['presensi_csrf'],
    'capture_token' => presensi_issue_capture_token(),
    'capture_expires_in' => 300,
]);
