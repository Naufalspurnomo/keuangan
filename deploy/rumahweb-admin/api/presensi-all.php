<?php
declare(strict_types=1);
require __DIR__ . '/presensi-common.php';

presensi_require_method('GET');
presensi_admin_session();

$destinationFilter = trim((string) ($_GET['destination'] ?? 'all'));
$period = trim((string) ($_GET['period'] ?? 'today'));
$search = trim((string) ($_GET['search'] ?? ''));
$limit = filter_var($_GET['limit'] ?? 50, FILTER_VALIDATE_INT);
$offset = filter_var($_GET['offset'] ?? 0, FILTER_VALIDATE_INT);
$searchLength = presensi_utf8_length($search);
if (!in_array($destinationFilter, ['all', 'office', 'project'], true)
    || !in_array($period, ['today', 'all'], true)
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
    try {
        $checkIn = new DateTimeImmutable((string) $record['check_in']['occurred_at']);
    } catch (Throwable) {
        continue;
    }
    if ($period === 'today' && $record['status'] !== 'active' && $checkIn->setTimezone(new DateTimeZone('Asia/Jakarta'))->format('Y-m-d') !== $today) continue;
    if ($needle !== '' && !str_contains(strtolower($record['employee_name'] . ' ' . $record['destination_name']), $needle)) continue;
    $matches[] = $record;
}
$total = count($matches);
$active = 0;
foreach ($matches as $record) {
    if ($record['status'] === 'active') $active++;
}
$page = array_slice($matches, (int) $offset, (int) $limit);
$nextOffset = (int) $offset + count($page) < $total ? (int) $offset + count($page) : null;

presensi_json_response(200, [
    'version' => 'presensi.admin.feed.v1',
    'filters' => [
        'destination' => $destinationFilter,
        'period' => $period,
        'search' => $search,
    ],
    'records' => $page,
    'summary' => [
        'total' => $total,
        'active' => $active,
        'completed' => $total - $active,
    ],
    'pagination' => [
        'limit' => (int) $limit,
        'offset' => (int) $offset,
        'next_offset' => $nextOffset,
    ],
]);
