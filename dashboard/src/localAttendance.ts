import type { PresensiRecord } from './ProjectPresensiPanel'

export type LocalDestination = { id: string; name: string; status?: string }

// Both local views use the same examples. Live panels always use the admin APIs.
export function localAttendance(project: LocalDestination | null): PresensiRecord[] {
  const destination = project?.name ?? 'Kantor'
  const key = project?.id ?? 'office'
  const now = new Date()
  now.setUTCMinutes(0, 0, 0)
  const evidence = (id: string, hoursAgo: number) => ({
    id: `${key}-${id}`,
    occurred_at: new Date(now.getTime() - hoursAgo * 3_600_000).toISOString(),
    accuracy_m: 0, latitude: null, longitude: null, photo_url: '',
    whatsapp_delivery: { status: 'unknown' as const },
  })
  const row = (active: boolean): PresensiRecord => ({
    id: `${key}-${active ? 'open' : 'closed'}`,
    employee_id: `sample-${key}-${active ? 1 : 2}`,
    employee_name: `${active ? 'Tim pagi' : 'Tim sore'} · ${destination}`,
    project_id: project?.id ?? null,
    project_name: project?.name ?? null,
    destination_type: project ? 'project' : 'office',
    destination_id: key,
    destination_name: destination,
    check_in: evidence(active ? 'start' : 'in', active ? 1 : 10),
    check_out: active ? null : evidence('out', 2),
    status: active ? 'active' : 'completed',
    duration_minutes: active ? null : 480,
  })
  return !project || project.status === 'active' ? [row(true), row(false)] : [row(false)]
}
