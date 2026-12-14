import { strToU8, zipSync } from 'fflate'
import type { PresensiRecord } from './ProjectPresensiPanel'
import regularFontUrl from './assets/Montserrat-Regular.ttf?url'

const timeWib = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const dateLabel = (value: string) => timeWib.format(new Date(value)).replace(',', '')

export type AttendanceRow = [string, string, string, string, string, number | '']
export function attendanceRows(records: readonly PresensiRecord[]): AttendanceRow[] {
  return records.map(record => [
    record.employee_name,
    record.destination_name || record.project_name || 'Kantor',
    dateLabel(record.check_in.occurred_at),
    record.check_out ? dateLabel(record.check_out.occurred_at) : '',
    record.status === 'completed' ? 'Selesai' : 'Berjalan',
    record.status === 'completed' && record.duration_minutes !== null ? record.duration_minutes : '',
  ])
}

const xml = (value: string) => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
const header = ['Karyawan', 'Tujuan', 'Masuk (WIB)', 'Pulang (WIB)', 'Status', 'Durasi selesai (menit)']
const xmlStart = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'

/** Inline strings ensure names beginning with =, +, - or @ never become formulas. */
export function createAttendanceXlsx(records: readonly PresensiRecord[], scope = 'Semua riwayat · WIB'): Uint8Array {
  const rows: (string | number)[][] = [header, ...attendanceRows(records)]
  const content = rows.map((row, index) => {
    const cells = row.map((value, col) => {
      const ref = String.fromCharCode(65 + col) + (index + 1)
      return typeof value === 'number'
        ? `<c r="${ref}"><v>${value}</v></c>`
        : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`
    }).join('')
    return `<row r="${index + 1}">${cells}</row>`
  }).join('')
  const files: Record<string, string> = {
    '[Content_Types].xml': `${xmlStart}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    '_rels/.rels': `${xmlStart}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${xmlStart}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Presensi" sheetId="1" r:id="rId1"/><sheet name="Filter" sheetId="2" r:id="rId2"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${xmlStart}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>`,
    'xl/worksheets/sheet1.xml': `${xmlStart}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="2" width="32" customWidth="1"/><col min="3" max="6" width="22" customWidth="1"/></cols><sheetData>${content}</sheetData></worksheet>`,
    'xl/worksheets/sheet2.xml': `${xmlStart}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="1" width="100" customWidth="1"/></cols><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t xml:space="preserve">${xml(scope)}</t></is></c></row></sheetData></worksheet>`,
  }
  return zipSync(Object.fromEntries(Object.entries(files).map(([name, data]) => [name, strToU8(data)])), { level: 6 })
}

export async function createAttendancePdf(records: readonly PresensiRecord[], scope: string): Promise<Uint8Array> {
  const [{ jsPDF }, { default: autoTable }, response] = await Promise.all([
    import('jspdf'), import('jspdf-autotable'), fetch(regularFontUrl, { cache: 'force-cache' }),
  ])
  if (!response.ok) throw new Error('Font laporan tidak dapat dimuat.')
  const fontBytes = new Uint8Array(await response.arrayBuffer())
  let binary = ''
  for (let offset = 0; offset < fontBytes.length; offset += 8192) binary += String.fromCharCode(...fontBytes.subarray(offset, offset + 8192))
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
  doc.addFileToVFS('Montserrat-Regular.ttf', btoa(binary))
  doc.addFont('Montserrat-Regular.ttf', 'Holla', 'normal')
  doc.setFont('Holla', 'normal')
  doc.setFontSize(16)
  doc.text('Rekap Presensi', 14, 16)
  doc.setFontSize(9)
  const scopeLines = doc.splitTextToSize(scope, 265) as string[]
  doc.text(scopeLines, 14, 23)
  autoTable(doc, {
    startY: 27 + scopeLines.length * 4,
    head: [header],
    body: attendanceRows(records).map(row => row.map(String)),
    styles: { font: 'Holla', fontStyle: 'normal', fontSize: 8, cellPadding: 2.5, overflow: 'linebreak' },
    headStyles: { fillColor: [22, 55, 70], textColor: [255, 255, 255], fontStyle: 'normal' },
    columnStyles: { 0: { cellWidth: 47 }, 1: { cellWidth: 66 }, 2: { cellWidth: 35 }, 3: { cellWidth: 35 }, 4: { cellWidth: 24 }, 5: { cellWidth: 35 } },
  })
  return new Uint8Array(doc.output('arraybuffer'))
}

export function downloadAttendanceFile(bytes: Uint8Array, name: string, type: string): void {
  const blob = new Blob([new Uint8Array(bytes)], { type })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  anchor.click()
  // Allow the browser to start reading before releasing the object URL.
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
