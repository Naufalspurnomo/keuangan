import { strToU8, zipSync } from 'fflate'

import type { AgentCell, AgentColumnType, AgentFileContent, AgentFileSection } from './agentApi'
import regularFontUrl from './assets/Montserrat-Regular.ttf?url'
import semiBoldFontUrl from './assets/Montserrat-SemiBold-latin.ttf?url'
import logoUrl from './assets/hollawall-logo.png'

type TableSection = Extract<AgentFileSection, { kind: 'table' }>

const MIME = {
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv;charset=utf-8',
} as const
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const wholeNumber = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 })
const shortDate = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const timeWib = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' })

export const rupiah = (value: number) => `${value < 0 ? '-' : ''}Rp${wholeNumber.format(Math.abs(value))}`

export function cellLabel(value: AgentCell, type: AgentColumnType): string {
  if (value === null || value === '') return ''
  if (typeof value === 'number') return type === 'money' ? rupiah(value) : wholeNumber.format(value)
  return type === 'date' && ISO_DATE.test(value) ? shortDate.format(new Date(`${value}T00:00:00Z`)) : value
}

/** Labels from the server carry ISO dates and internal refs; people read neither. */
export const readable = (value: string) => value.replace(/\s*\([TPHD]-[0-9a-f]{8}\)/g, '').replace(/\b\d{4}-\d{2}-\d{2}\b/g, (date) => cellLabel(date, 'date'))

/** An empty side of a ledger row reads better blank than as Rp0. */
const documentCell = (value: AgentCell, type: AgentColumnType) => type === 'money' && value === 0 ? '–' : cellLabel(value, type)
export const isNumeric = (type: AgentColumnType) => type === 'money' || type === 'number'

function throughLabel(content: AgentFileContent) {
  if (!content.data_through) return ''
  const date = new Date(content.data_through)
  return ISO_DATE.test(content.data_through) ? cellLabel(content.data_through, 'date') : Number.isNaN(date.getTime()) ? '' : `${timeWib.format(date)} WIB`
}

// ---- CSV ---------------------------------------------------------------
const csvCell = (value: AgentCell) => {
  if (typeof value === 'number') return String(value)
  const text = value ?? ''
  return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`
}
const tables = (content: AgentFileContent) => content.sections.filter((section): section is TableSection => section.kind === 'table')

export function createAgentCsv(content: AgentFileContent): string {
  const blocks = tables(content).map((table, _index, all) => [
    ...(all.length > 1 && table.title ? [csvCell(table.title)] : []),
    table.columns.map((column) => csvCell(column.label)).join(','),
    ...table.rows.map((row) => row.map(csvCell).join(',')),
  ].join('\r\n'))
  return `\uFEFF${blocks.join('\r\n\r\n')}`
}

// ---- Excel -------------------------------------------------------------
const xml = (value: string) => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const RELATION = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
/** Positions in cellXfs below. */
const STYLE = { text: 0, title: 1, head: 2, date: 3, number: 4, total: 5, totalLabel: 6, note: 7, headNumber: 8, wrap: 9 } as const
const STYLES = `${XML}<styleSheet xmlns="${MAIN}"><numFmts count="1"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/></numFmts>`
  + '<fonts count="5"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="15"/><color rgb="FF163746"/><name val="Calibri"/></font>'
  + '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><sz val="10"/><color rgb="FF526B76"/><name val="Calibri"/></font></fonts>'
  + '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF163746"/></patternFill></fill></fills>'
  + '<borders count="2"><border/><border><top style="thin"><color rgb="FF163746"/></top></border></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="10">'
  + '<xf/><xf fontId="1" applyFont="1"/><xf fontId="2" fillId="2" applyFont="1" applyFill="1"/><xf numFmtId="164" applyNumberFormat="1"><alignment horizontal="left"/></xf><xf numFmtId="3" applyNumberFormat="1"/>'
  + '<xf numFmtId="3" fontId="3" borderId="1" applyNumberFormat="1" applyFont="1" applyBorder="1"/><xf fontId="3" borderId="1" applyFont="1" applyBorder="1"/><xf fontId="4" applyFont="1"/>'
  + '<xf fontId="2" fillId="2" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="right"/></xf><xf applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs></styleSheet>'

function columnName(index: number): string {
  return index < 26 ? String.fromCharCode(65 + index) : columnName(Math.floor(index / 26) - 1) + String.fromCharCode(65 + index % 26)
}
/** Text is always inline, so a name that begins with "=" can never become a formula. */
const xlsxCell = (value: AgentCell, column: number, row: number, style: number) => {
  const reference = `r="${columnName(column)}${row}" s="${style}"`
  if (value === null || value === '') return `<c ${reference}/>`
  return typeof value === 'number' ? `<c ${reference}><v>${value}</v></c>`
    : `<c ${reference} t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`
}
const excelDate = (value: AgentCell): AgentCell => typeof value === 'string' && ISO_DATE.test(value) ? Math.round(Date.parse(`${value}T00:00:00Z`) / 86_400_000) + 25_569 : value

function tableSheet(content: AgentFileContent, table: TableSection) {
  const rows: string[] = []
  const add = (cells: Array<[AgentCell, number]>) => {
    const position = rows.length + 1
    rows.push(`<row r="${position}">${cells.map(([value, style], column) => xlsxCell(value, column, position, style)).join('')}</row>`)
  }
  add([[content.title, STYLE.title]])
  add([[[table.title, content.subtitle && readable(content.subtitle), throughLabel(content) && `Data sampai ${throughLabel(content)}`].filter(Boolean).join(' · '), STYLE.note]])
  add([])
  add(table.columns.map((column) => [column.label, isNumeric(column.type) ? STYLE.headNumber : STYLE.head]))
  const head = rows.length
  for (const row of table.rows) add(row.map((value, index) => {
    const type = table.columns[index].type
    return type === 'date' ? [excelDate(value), STYLE.date] : [value, isNumeric(type) ? STYLE.number : STYLE.text]
  }))
  const last = rows.length
  if (table.totals?.length) {
    add([])
    for (const [label, value] of table.totals) add([[label, STYLE.totalLabel], [value, STYLE.total]])
  }
  const widths = table.columns.map((column, index) => {
    const longest = table.rows.slice(0, 500).reduce((size, row) => Math.max(size, cellLabel(row[index], column.type).length), column.label.length)
    return `<col min="${index + 1}" max="${index + 1}" width="${Math.min(52, Math.max(14, longest + 3))}" customWidth="1"/>`
  }).join('')
  return `${XML}<worksheet xmlns="${MAIN}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="${head}" topLeftCell="A${head + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
    + `<cols>${widths}</cols><sheetData>${rows.join('')}</sheetData><autoFilter ref="A${head}:${columnName(table.columns.length - 1)}${last}"/></worksheet>`
}

export function createAgentXlsx(content: AgentFileContent): Uint8Array {
  const sheets: Array<[string, string]> = tables(content).map((table, index) => [table.title || (index ? `Data ${index + 1}` : 'Data'), tableSheet(content, table)])
  const notes = content.sections.filter((section): section is Extract<AgentFileSection, { kind: 'text' }> => section.kind === 'text')
  if (notes.length) {
    const lines: Array<[string, number]> = [[content.title, STYLE.title], ...notes.flatMap((note): Array<[string, number]> => [
      ['', STYLE.text], ...(note.title ? [[note.title, STYLE.totalLabel] as [string, number]] : []), [note.text.replace(/\*\*/g, ''), STYLE.wrap]])]
    sheets.push(['Catatan', `${XML}<worksheet xmlns="${MAIN}"><cols><col min="1" max="1" width="100" customWidth="1"/></cols><sheetData>${lines.map(([text, style], index) => `<row r="${index + 1}">${xlsxCell(text, 0, index + 1, style)}</row>`).join('')}</sheetData></worksheet>`])
  }
  const used = new Set<string>()
  const names = sheets.map(([wanted]) => {
    const base = wanted.replace(/[\\/?*[\]:']/g, ' ').trim().slice(0, 28) || 'Data'
    let name = base
    for (let copy = 2; used.has(name.toLowerCase()); copy += 1) name = `${base} ${copy}`
    used.add(name.toLowerCase())
    return name
  })
  const each = (build: (index: number) => string) => sheets.map((_, index) => build(index + 1)).join('')
  const files: Record<string, string> = {
    '[Content_Types].xml': `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${each((id) => `<Override PartName="/xl/worksheets/sheet${id}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)}</Types>`,
    '_rels/.rels': `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${RELATION}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${XML}<workbook xmlns="${MAIN}" xmlns:r="${RELATION}"><sheets>${names.map((name, index) => `<sheet name="${xml(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${each((id) => `<Relationship Id="rId${id}" Type="${RELATION}/worksheet" Target="worksheets/sheet${id}.xml"/>`)}<Relationship Id="rId${sheets.length + 1}" Type="${RELATION}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': STYLES,
  }
  sheets.forEach(([, sheet], index) => { files[`xl/worksheets/sheet${index + 1}.xml`] = sheet })
  return zipSync(Object.fromEntries(Object.entries(files).map(([name, data]) => [name, strToU8(data)])), { level: 6 })
}

// ---- PDF ---------------------------------------------------------------
async function base64(url: string) {
  const response = await fetch(url, { cache: 'force-cache' })
  if (!response.ok) throw new Error('Font atau logo dokumen tidak dapat dimuat. Coba lagi.')
  const bytes = new Uint8Array(await response.arrayBuffer())
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
  return btoa(binary)
}

export async function createAgentPdf(content: AgentFileContent, now = new Date()): Promise<Uint8Array> {
  const [{ jsPDF }, { default: autoTable }, regular, semiBold, logo] = await Promise.all([
    import('jspdf'), import('jspdf-autotable'), base64(regularFontUrl), base64(semiBoldFontUrl), base64(logoUrl),
  ])
  const wide = tables(content).some((table) => table.columns.length > 5)
  const doc = new jsPDF({ orientation: wide ? 'landscape' : 'portrait', unit: 'mm', format: 'a4', compress: true })
  doc.addFileToVFS('Montserrat-Regular.ttf', regular)
  doc.addFont('Montserrat-Regular.ttf', 'Holla', 'normal')
  doc.addFileToVFS('Montserrat-SemiBold.ttf', semiBold)
  doc.addFont('Montserrat-SemiBold.ttf', 'Holla', 'bold')
  const width = doc.internal.pageSize.getWidth()
  const height = doc.internal.pageSize.getHeight()
  const margin = 16
  const inner = width - margin * 2
  const navy = () => doc.setTextColor(22, 55, 70)
  const muted = () => doc.setTextColor(82, 107, 118)

  doc.addImage(`data:image/png;base64,${logo}`, 'PNG', width - margin - 17, 12, 17, 17)
  navy()
  doc.setFont('Holla', 'bold')
  doc.setFontSize(17)
  const title = doc.splitTextToSize(content.title, inner - 26) as string[]
  doc.text(title, margin, 19)
  let y = 19 + (title.length - 1) * 7
  muted()
  doc.setFont('Holla', 'normal')
  doc.setFontSize(9)
  const through = throughLabel(content)
  const lines = [content.subtitle && readable(content.subtitle), ['Hollawall Group', through && `Data sampai ${through}`].filter(Boolean).join(' · ')].filter((line): line is string => Boolean(line))
  for (const line of lines) for (const part of doc.splitTextToSize(line, inner - 26) as string[]) { y += 5; doc.text(part, margin, y) }
  y = Math.max(y + 6, 33)
  doc.setDrawColor(22, 55, 70)
  doc.setLineWidth(0.4)
  doc.line(margin, y, width - margin, y)
  y += 8
  const room = (needed: number) => { if (y + needed > height - 18) { doc.addPage(); y = 20 } }
  const heading = (text: string | null | undefined, needed: number) => {
    if (!text) return
    room(needed)
    navy()
    doc.setFont('Holla', 'bold')
    doc.setFontSize(11.5)
    doc.text(doc.splitTextToSize(text, inner) as string[], margin, y + 2)
    y += 7
  }

  for (const section of content.sections) {
    if (section.kind === 'text') {
      heading(section.title, 20)
      doc.setTextColor(41, 57, 65)
      doc.setFont('Holla', 'normal')
      doc.setFontSize(9.5)
      for (const line of doc.splitTextToSize(section.text.replace(/\*\*/g, ''), inner) as string[]) { room(6); doc.text(line, margin, y + 2); y += 5.2 }
      y += 5
      continue
    }
    heading(section.title, 36)
    if (section.totals?.length) {
      room(30)
      const box = inner / section.totals.length
      doc.setFillColor(238, 244, 245)
      doc.roundedRect(margin, y, inner, 16, 2, 2, 'F')
      section.totals.forEach(([label, value], index) => {
        muted()
        doc.setFont('Holla', 'normal')
        doc.setFontSize(8)
        doc.text(label, margin + 5 + index * box, y + 6)
        navy()
        doc.setFont('Holla', 'bold')
        doc.setFontSize(11)
        doc.text(cellLabel(value, 'money'), margin + 5 + index * box, y + 12)
      })
      y += 21
    }
    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin, top: 18, bottom: 18 },
      head: [section.columns.map((column) => column.label)],
      body: section.rows.length ? section.rows.map((row) => row.map((value, index) => documentCell(value, section.columns[index].type)))
        : [[{ content: 'Tidak ada data yang cocok.', colSpan: section.columns.length }]],
      theme: 'plain',
      rowPageBreak: 'avoid',
      styles: { font: 'Holla', fontStyle: 'normal', fontSize: 8, cellPadding: { vertical: 2.2, horizontal: 2 }, textColor: [41, 57, 65], overflow: 'linebreak', lineColor: [217, 227, 231], lineWidth: { bottom: 0.2 } },
      headStyles: { fontStyle: 'bold', fillColor: [22, 55, 70], textColor: 255, lineWidth: 0 },
      columnStyles: Object.fromEntries(section.columns.map((column, index) => [index, isNumeric(column.type) ? { halign: 'right' as const, cellWidth: column.type === 'money' ? 30 : 22 } : column.type === 'date' ? { cellWidth: 25 } : {}])),
      didParseCell: (hook) => { if (hook.section === 'head' && isNumeric(section.columns[hook.column.index].type)) hook.cell.styles.halign = 'right' },
    })
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 10
  }

  const pages = doc.getNumberOfPages()
  for (let page = 1; page <= pages; page += 1) {
    doc.setPage(page)
    muted()
    doc.setFont('Holla', 'normal')
    doc.setFontSize(7.5)
    doc.text(`Dibuat ${timeWib.format(now)} WIB`, margin, height - 9)
    doc.text(`${page} / ${pages}`, width - margin, height - 9, { align: 'right' })
  }
  doc.setProperties({ title: content.title, author: 'Hollawall Group' })
  return new Uint8Array(doc.output('arraybuffer'))
}

export async function downloadAgentFile(content: AgentFileContent) {
  const bytes: BlobPart = content.format === 'pdf' ? await createAgentPdf(content) as Uint8Array<ArrayBuffer>
    : content.format === 'xlsx' ? createAgentXlsx(content) as Uint8Array<ArrayBuffer> : createAgentCsv(content)
  const url = URL.createObjectURL(new Blob([bytes], { type: MIME[content.format] }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `${content.title.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Hollawall'}.${content.format}`
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
