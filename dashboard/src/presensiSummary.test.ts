import { describe, expect, it } from 'vitest'
import type { PresensiRecord } from './ProjectPresensiPanel'
import { sessionTouchesDay, summarizeProjectSessions } from './presensiSummary'

const session = (id: string, employee: string, start: string, minutes: number | null): PresensiRecord => ({
  id, employee_id: employee, employee_name: employee, project_id: 'project', project_name: 'Mural',
  check_in: { id: id + '-in', occurred_at: start, latitude: 0, longitude: 0, accuracy_m: 5, photo_url: '' },
  check_out: minutes === null ? null : { id: id + '-out', occurred_at: new Date(Date.parse(start) + minutes * 60000).toISOString(), latitude: 0, longitude: 0, accuracy_m: 5, photo_url: '' },
  status: minutes === null ? 'active' : 'completed', duration_minutes: minutes,
})

describe('project attendance summary', () => {
  it('counts a midnight session once and groups sessions by their Jakarta start date', () => {
    const result = summarizeProjectSessions([
      session('a', 'Anton', '2026-12-14T14:00:00Z', 300),
      session('b', 'Anton', '2026-12-14T03:00:00Z', 60),
      session('c', 'Rudi', '2026-12-16T03:00:00Z', 120),
      session('d', 'Anton', '2026-12-16T14:00:00Z', null),
    ])
    expect(result).toMatchObject({ people: 2, days: 2, sessions: 4, running: 1, completedMinutes: 480 })
    expect(result.employees).toEqual([
      { id: 'Anton', name: 'Anton', days: 2, sessions: 3, minutes: 360 },
      { id: 'Rudi', name: 'Rudi', days: 1, sessions: 1, minutes: 120 },
    ])
  })
  it('shows a completed overnight session on either calendar day', () => {
    const record = session('night', 'Anton', '2026-12-14T14:00:00Z', 300)
    expect(sessionTouchesDay(record, '2026-12-14')).toBe(true)
    expect(sessionTouchesDay(record, '2026-12-15')).toBe(true)
    expect(sessionTouchesDay(record, '2026-12-16')).toBe(false)
  })
})
