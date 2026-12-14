import { describe, expect, it } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'
import type { PresensiRecord } from './ProjectPresensiPanel'
import { attendanceRows, createAttendanceXlsx } from './presensiExport'

const rows: PresensiRecord[] = [{
  id: 'a', employee_id: 'worker-1', employee_name: '=Anton & Rudi',
  project_id: 'p', project_name: 'Mural <Sekolah>',
  check_in: { id: 'in', occurred_at: '2026-12-14T14:00:00Z', latitude: 1, longitude: 2, accuracy_m: 3, photo_url: '' },
  check_out: { id: 'out', occurred_at: '2026-12-14T19:00:00Z', latitude: 1, longitude: 2, accuracy_m: 3, photo_url: '' },
  status: 'completed', duration_minutes: 300,
}, {
  id: 'b', employee_id: 'worker-2', employee_name: 'Naufal',
  project_id: null, project_name: null, destination_type: 'office', destination_name: 'Kantor',
  check_in: { id: 'in2', occurred_at: '2026-12-15T14:00:00Z', latitude: 1, longitude: 2, accuracy_m: 3, photo_url: '' },
  check_out: null, status: 'active', duration_minutes: null,
}]

describe('attendance export', () => {
  it('keeps an overnight session on one row, records WIB and leaves active duration blank', () => {
    const result = attendanceRows(rows)
    expect(result).toHaveLength(2)
    expect(result[0]).toEqual(['=Anton & Rudi', 'Mural <Sekolah>', '14/12/2026 21:00', '15/12/2026 02:00', 'Selesai', 300])
    expect(result[1][4]).toBe('Berjalan')
    expect(result[1][5]).toBe('')
  })
  it('writes a genuine XLSX with names stored as literal strings', () => {
    const entries = unzipSync(createAttendanceXlsx(rows, 'Project mural · 14 Desember'))
    const sheet = strFromU8(entries['xl/worksheets/sheet1.xml'])
    expect(entries['[Content_Types].xml']).toBeDefined()
    expect(sheet).toContain('t="inlineStr"')
    expect(sheet).toContain('=Anton &amp; Rudi')
    expect(sheet).toContain('Mural &lt;Sekolah&gt;')
    expect(sheet).not.toContain('<f>')
    expect(sheet).toContain('<v>300</v>')
    expect(strFromU8(entries['xl/worksheets/sheet2.xml'])).toContain('Project mural · 14 Desember')
  })
})
