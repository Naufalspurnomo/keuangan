import type { PresensiRecord } from './ProjectPresensiPanel'

const jakartaDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit',
})

export function sessionTouchesDay(record: PresensiRecord, day: string): boolean {
  const start = jakartaDate.format(new Date(record.check_in.occurred_at))
  const end = record.check_out ? jakartaDate.format(new Date(record.check_out.occurred_at)) : day
  return start <= day && day <= end
}

/** A workday is the Jakarta calendar date on which a session started. */
export function summarizeProjectSessions(records: readonly PresensiRecord[]) {
  const people = new Map<string, { name: string; days: Set<string>; sessions: number; minutes: number }>()
  const dates = new Set<string>()
  let completedMinutes = 0
  let running = 0
  for (const record of records) {
    const date = jakartaDate.format(new Date(record.check_in.occurred_at))
    dates.add(date)
    const person = people.get(record.employee_id) ?? { name: record.employee_name, days: new Set<string>(), sessions: 0, minutes: 0 }
    person.days.add(date)
    person.sessions++
    if (record.status === 'active') running++
    if (record.status === 'completed' && record.duration_minutes !== null && Number.isFinite(record.duration_minutes) && record.duration_minutes >= 0) {
      person.minutes += record.duration_minutes
      completedMinutes += record.duration_minutes
    }
    people.set(record.employee_id, person)
  }
  return { people: people.size, days: dates.size, sessions: records.length, completedMinutes, running,
    employees: [...people.entries()].map(([id, person]) => ({ id, name: person.name, days: person.days.size, sessions: person.sessions, minutes: person.minutes }))
      .sort((a, b) => a.name.localeCompare(b.name, 'id-ID')) }
}
