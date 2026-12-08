import type { FinanceProject } from './financeWorkspace'
import { calculateDocumentTotals, createEmptyDocumentDraft, type DocumentLineInput, type ProjectDocumentRecord, type ProjectQuotation } from './projectDocuments'

const money = (amount: number) => `Rp ${Math.round(amount).toLocaleString('id-ID')}`
const pdfText = (value: string) => value.replace(/[\u2010-\u2015\u2212]/g, '-').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\u00a0/g, ' ')

/** Local preview only: production documents are rendered and numbered by the server. */
export async function localProjectPdf(project: FinanceProject, item: ProjectDocumentRecord | ProjectQuotation): Promise<Blob> {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const pdf = new jsPDF({ format: 'a4', unit: 'mm' })
  const isQuotation = 'version' in item
  const title = isQuotation ? 'QUOTATION' : item.type === 'invoice' ? 'INVOICE' : item.type === 'receipt' ? 'KUITANSI' : 'SALES ORDER'
  const number = isQuotation ? item.official_number || `Versi ${item.version}` : item.number || 'Draf'
  const lines: DocumentLineInput[] = item.lines ?? []
  const total = isQuotation ? item.amount : item.totals.total
  const recipient = isQuotation ? item.recipient_name || project.client : item.client_signatory || project.client
  const date = isQuotation ? item.created_at.slice(0, 10) : item.issue_date
  pdf.setTextColor(20, 52, 67)
  pdf.setFont('helvetica', 'bold')
  pdf.setFontSize(18)
  pdf.text(project.company.toUpperCase(), 16, 20)
  pdf.setFontSize(10)
  pdf.text('PRATINJAU LOKAL', 194, 19, { align: 'right' })
  pdf.setDrawColor(8, 127, 138)
  pdf.line(16, 25, 194, 25)
  pdf.setFontSize(17)
  pdf.text(title, 16, 37)
  pdf.setFontSize(10)
  pdf.setFont('helvetica', 'normal')
  pdf.text(`${number}  |  ${date}`, 16, 44)
  const projectLines = pdf.splitTextToSize(pdfText(`Project: ${project.name}`), 178) as string[]
  const clientLines = pdf.splitTextToSize(pdfText(`Klien: ${recipient || '-'}`), 178) as string[]
  pdf.text(projectLines, 16, 54)
  const clientY = 54 + projectLines.length * 5
  pdf.text(clientLines, 16, clientY)
  let contentY = clientY + clientLines.length * 5 + 3
  const deadline = isQuotation ? item.valid_until : item.type === 'invoice' ? item.due_date : item.valid_until
  if (deadline) { pdf.text(`${!isQuotation && item.type === 'invoice' ? 'Jatuh tempo' : 'Berlaku sampai'}: ${deadline}`, 16, contentY); contentY += 7 }
  if (item.project_image_url) {
    const properties = pdf.getImageProperties(item.project_image_url)
    const scale = Math.min(178 / properties.width, 55 / properties.height)
    const width = properties.width * scale
    const height = properties.height * scale
    if (contentY + height > 265) { pdf.addPage(); contentY = 20 }
    pdf.addImage(item.project_image_url, properties.fileType, 16, contentY, width, height)
    contentY += height + 6
  }
  const body = !isQuotation && item.type === 'receipt'
    ? item.allocations.map((allocation) => [pdfText(allocation.description || allocation.source_key), '1', money(allocation.amount), money(allocation.amount)])
    : lines.map((line, index) => {
      const gross = Math.round(line.unit_price * Number(line.quantity || 0))
      const subtotal = !isQuotation ? item.totals.lines[index]?.total ?? 0 : gross - Math.round(gross * Number(line.discount_percent || 0) / 100)
      return [pdfText(line.description), pdfText(`${line.quantity} ${line.unit}`), money(line.unit_price), money(subtotal)]
    })
  autoTable(pdf, {
    startY: contentY,
    head: [['Uraian', 'Jumlah', 'Harga satuan', 'Subtotal']],
    body,
    theme: 'plain',
    styles: { font: 'helvetica', fontSize: 9, cellPadding: 3, overflow: 'linebreak', textColor: [20, 52, 67] },
    headStyles: { fillColor: [229, 239, 238], fontStyle: 'bold' },
    columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' } },
    margin: { left: 16, right: 16 },
  })
  const lastTable = (pdf as typeof pdf & { lastAutoTable?: { finalY: number } }).lastAutoTable
  let y = (lastTable?.finalY ?? 70) + 8
  const totals = isQuotation && lines.length ? calculateDocumentTotals({ ...createEmptyDocumentDraft(item.project_id, 'sales_order', date), lines, discount_mode: item.discount_mode ?? 'none', discount_value: item.discount_value ?? '0', tax_percent: item.tax_percent ?? '0' }) : !isQuotation ? item.totals : null
  const totalLines: Array<[string, number]> = totals && (totals.document_discount || totals.tax)
    ? [['Subtotal', totals.subtotal], ...(totals.document_discount ? [['Diskon', -totals.document_discount] as [string, number]] : []), ...(totals.tax ? [['Pajak', totals.tax] as [string, number]] : [])] : []
  if (y + totalLines.length * 6 > 250) { pdf.addPage(); y = 20 }
  pdf.setFont('helvetica', 'normal')
  pdf.setFontSize(10)
  for (const [label, value] of totalLines) { pdf.text(`${label}: ${value < 0 ? '-' : ''}${money(Math.abs(value))}`, 194, y, { align: 'right' }); y += 6 }
  if (y > 265) { pdf.addPage(); y = 20 }
  pdf.setFont('helvetica', 'bold')
  pdf.setFontSize(12)
  pdf.text(`Total: ${money(total)}`, 194, y, { align: 'right' })
  const notes = isQuotation ? item.content_notes : item.notes
  for (const [label, value] of [['Syarat pembayaran', item.payment_terms], ['Catatan', notes]] as const) {
    if (!value) continue
    pdf.setFont('helvetica', 'normal')
    pdf.setFontSize(9)
    y += 12
    for (const line of pdf.splitTextToSize(pdfText(`${label}: ${value}`), 170) as string[]) {
      if (y > 276) { pdf.addPage(); y = 20 }
      pdf.text(line, 16, y)
      y += 5
    }
  }
  const pages = pdf.getNumberOfPages()
  for (let page = 1; page <= pages; page += 1) {
    pdf.setPage(page)
    pdf.setFont('helvetica', 'normal')
    pdf.setFontSize(8)
    pdf.setTextColor(82, 107, 118)
    pdf.text('Pratinjau lokal - bukan dokumen resmi production', 16, 286)
    pdf.text(`${page} / ${pages}`, 194, 286, { align: 'right' })
  }
  return pdf.output('blob')
}
