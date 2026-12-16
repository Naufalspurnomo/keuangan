<?php
declare(strict_types=1);
require __DIR__ . '/presensi-common.php';

presensi_require_method('GET');
presensi_public_session();
$employee = presensi_public_employee();
$employeeId = $employee['id'];
$submissionId = trim((string) ($_GET['submission_id'] ?? ''));
$submissionAction = trim((string) ($_GET['submission_action'] ?? ''));
$submissionProject = trim((string) ($_GET['submission_project'] ?? ''));
$submissionDestinationType = trim((string) ($_GET['submission_destination_type'] ?? ''));
$submissionDestinationId = trim((string) ($_GET['submission_destination_id'] ?? ''));
if ($submissionId !== '') {
    $legacyRecovery = $submissionDestinationType === '' && $submissionDestinationId === '' && $submissionProject !== '';
    $destinationRecovery = in_array($submissionDestinationType, ['office', 'project'], true)
        && (($submissionDestinationType === 'office' && $submissionDestinationId === 'office')
            || ($submissionDestinationType === 'project' && preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iD', $submissionDestinationId) === 1));
    if (preg_match('/^sub-[a-f0-9]{32}$/', $submissionId) !== 1
        || !in_array($submissionAction, ['check_in', 'check_out'], true)
        || (!$legacyRecovery && !$destinationRecovery)) {
        presensi_error(422, 'submission_invalid', 'Identitas pengiriman tidak valid.');
    }
}
$events = presensi_read_events(presensi_store_paths());
$open = presensi_open_event($events, $employeeId);
$submissionReceived = false;
if ($submissionId !== '') {
    $expectedRecoveryHash = hash_hmac('sha256', $submissionId, (string) $_SESSION['presensi_recovery_key']);
    foreach ($events as $event) {
        if (!is_array($event)) continue;
        $destination = presensi_event_destination($event);
        $destinationMatches = $submissionDestinationType !== '' && $submissionDestinationId !== ''
            ? hash_equals($destination['type'], $submissionDestinationType) && hash_equals($destination['id'], $submissionDestinationId)
            : hash_equals((string) ($event['project_id'] ?? ''), $submissionProject);
        if (hash_equals((string) ($event['submission_id'] ?? ''), $submissionId)
            && hash_equals((string) ($event['employee_id'] ?? ''), $employeeId)
            && hash_equals((string) ($event['action'] ?? ''), $submissionAction)
            && $destinationMatches
            && hash_equals((string) ($event['recovery_hash'] ?? ''), $expectedRecoveryHash)) {
            $submissionReceived = true;
            break;
        }
    }
}
$recoveryCaptureToken = $submissionReceived ? presensi_issue_capture_token() : null;
$activeDestination = $open === null ? null : presensi_event_destination($open);
presensi_json_response(200, [
    'version' => 'presensi.status.v1',
    'employee' => $employee,
    'submission_received' => $submissionReceived,
    'recovery' => $submissionReceived ? [
        'csrf' => (string) $_SESSION['presensi_csrf'],
        'capture_token' => $recoveryCaptureToken,
    ] : null,
    'next_action' => $open === null ? 'check_in' : 'check_out',
    'active_destination' => $activeDestination === null ? null : [
        'type' => $activeDestination['type'],
        'id' => $activeDestination['id'],
        'name' => $activeDestination['name'],
    ],
    'active_project' => $activeDestination !== null && $activeDestination['type'] === 'project' ? [
        'id' => $activeDestination['id'],
        'name' => $activeDestination['name'],
    ] : null,
]);
