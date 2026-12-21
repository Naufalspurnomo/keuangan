<?php
declare(strict_types=1);
require __DIR__ . '/presensi-common.php';

presensi_require_method('GET');
presensi_public_session();
presensi_public_employee();
$config = presensi_config();
$projects = presensi_cached_active_projects($config);
presensi_json_response(200, [
    'version' => 'presensi.destinations.v1',
    'projects' => $projects,
    'destinations' => presensi_destinations_from_projects($projects),
]);
