<?php
declare(strict_types=1);
require __DIR__ . '/presensi-common.php';

presensi_require_method('GET');
presensi_admin_session();

$destinationFilter = trim((string) ($_GET['destination'] ?? 'all'));
$period = trim((string) ($_GET['period'] ?? 'today'));
$search = trim((string) ($_GET['search'] ?? ''));
$from = trim((string) ($_GET['from'] ?? ''));
$to = trim((string) ($_GET['to'] ?? ''));
$employeeIdFilter = trim((string) ($_GET['employee_id'] ?? ''));
$destinationIdFilter = trim((string) ($_GET['destination_id'] ?? ''));
$export = trim((string) ($_GET['export'] ?? ''));
$limit = filter_var($_GET['limit'] ?? 50, FILTER_VALIDATE_INT);
$offset = filter_var($_GET['offset'] ?? 0, FILTER_VALIDATE_INT);
$searchLength = presensi_utf8_length($search);
function valid_presensi_date(string $value): bool {
    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/D', $value)) return false;
    $parts = array_map('intval', explode('-', $value));
    return checkdate($parts[1], $parts[2], $parts[0]);
}
if (!in_array($destinationFilter, ['all', 'office', 'project'], true)
    || !in_array($period, ['today', 'all', 'range'], true)
    || !in_array($export, ['', '1'], true)
    || ($from !== '' && !valid_presensi_date($from)) || ($to !== '' && !valid_presensi_date($to))
    || ($from !== '' && $to !== '' && $from > $to)
    || strlen($employeeIdFilter) > 64 || strlen($destinationIdFilter) > 64
    || $searchLength === null || $searchLength > 100
    || $limit === false || $limit < 1 || $limit > 100
    || $offset === false || $offset < 0 || $offset > 100_000) {
    presensi_error(422, 'filter_invalid', 'Filter presensi tidak valid.');
}

$today = (new DateTimeImmutable('now', new DateTimeZone('Asia/Jakarta')))->format('Y-m-d');
$needle = strtolower($search);
$matches = [];
foreach (presensi_build_records(presensi_read_events(presensi_store_paths())) as $record) {
    if ($destinationFilter !== 'all' && $record['destination_type'] !== $destinationFilter) continue;
    if ($employeeIdFilter !== '' && $record['employee_id'] !== $employeeIdFilter) continue;
    if ($destinationIdFilter !== '' && $record['destination_id'] !== $destinationIdFilter) continue;
    try {
        $checkIn = new DateTimeImmutable((string) $record['check_in']['occurred_at']);
    } catch (Throwable) {
        continue;
    }
    if ($period === 'today' && $record['status'] !== 'active') {
        try {
            $startTodayCheck = $checkIn->setTimezone(new DateTimeZone('Asia/Jakarta'))->format('Y-m-d');
            $endTodayCheck = (new DateTimeImmutable((string) $record['check_out']['occurred_at']))->setTimezone(new DateTimeZone('Asia/Jakarta'))->format('Y-m-d');
        } catch (Throwable) { continue; }
        if ($startTodayCheck > $today || $endTodayCheck < $today) continue;
    }
    if ($period === 'range') {
        try {
            $start = $checkIn->setTimezone(new DateTimeZone('Asia/Jakarta'))->format('Y-m-d');
            $end = $record['check_out'] === null ? $today : (new DateTimeImmutable((string) $record['check_out']['occurred_at']))->setTimezone(new DateTimeZone('Asia/Jakarta'))->format('Y-m-d');
        } catch (Throwable) { continue; }
        if (($from !== '' && $end < $from) || ($to !== '' && $start > $to)) continue;
    }
    if ($needle !== '' && !str_contains(strtolower($record['employee_name'] . ' ' . $record['destination_name']), $needle)) continue;
    $matches[] = $record;
}
$total = count($matches);
$active = 0;
$people = [];
$employees = [];
$groups = [];
$minutes = 0;
foreach ($matches as $record) {
    if ($record['status'] === 'active') $active++;
    $employeeId = $record['employee_id'];
    $people[$employeeId] = true;
    if (!isset($employees[$employeeId])) {
        $employees[$employeeId] = ['id' => $employeeId, 'name' => $record['employee_name'], 'sessions' => 0, 'minutes' => 0, 'days' => [], 'destinations' => []];
    }
    $employees[$employeeId]['sessions']++;
    $employees[$employeeId]['days'][(new DateTimeImmutable((string) $record['check_in']['occurred_at']))->setTimezone(new DateTimeZone('Asia/Jakarta'))->format('Y-m-d')] = true;
    $key = $record['destination_type'] . ':' . $record['destination_id'];
    if (!isset($groups[$key])) {
        $groups[$key] = ['name' => $record['destination_name'], 'destination_type' => $record['destination_type'], 'destination_id' => $record['destination_id'], 'sessions' => 0, 'minutes' => 0, 'people' => []];
    }
    $groups[$key]['sessions']++;
    $groups[$key]['people'][$employeeId] = true;
    $employees[$employeeId]['destinations'][$key] = true;
    if ($record['status'] === 'completed' && $record['duration_minutes'] !== null) {
        $minutes += $record['duration_minutes'];
        $groups[$key]['minutes'] += $record['duration_minutes'];
        $employees[$employeeId]['minutes'] += $record['duration_minutes'];
    }
}
foreach ($groups as &$group) $group['people'] = count($group['people']);
unset($group);
foreach ($employees as &$employee) {
    $employee['days'] = count($employee['days']);
    $employee['destinations'] = count($employee['destinations']);
}
unset($employee);
$page = $export === '1' ? $matches : array_slice($matches, (int) $offset, (int) $limit);
$nextOffset = $export === '1' ? null : ((int) $offset + count($page) < $total ? (int) $offset + count($page) : null);

presensi_json_response(200, [
    'version' => 'presensi.admin.feed.v1',
    'filters' => [
        'destination' => $destinationFilter,
        'period' => $period,
        'search' => $search,
        'from' => $from,
        'to' => $to,
        'employee_id' => $employeeIdFilter,
        'destination_id' => $destinationIdFilter,
    ],
    'records' => $page,
    'summary' => [
        'total' => $total,
        'active' => $active,
        'completed' => $total - $active,
        'people' => count($people),
        'completed_minutes' => $minutes,
        'destinations' => array_values($groups),
        'employees' => array_values($employees),
    ],
    'pagination' => [
        'limit' => (int) $limit,
        'offset' => $export === '1' ? 0 : (int) $offset,
        'next_offset' => $nextOffset,
    ],
]);
