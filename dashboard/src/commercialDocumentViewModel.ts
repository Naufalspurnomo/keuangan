import { commercialPolicy, normalizeCommercialLine, type TemplateKey } from './commercialDocumentPolicy'
import {
  calculateDocumentTotals,
  type CalculatedDocumentLine,
  type DocumentLineInput,
  type DocumentTotals,
  type ProjectDocumentDraft,
  type ProjectDocumentRecord,
  type ProjectRecord,
} from './projectDocuments'

export function projectTemplateKey(project: ProjectRecord, explicit = ''): TemplateKey {
  return commercialPolicy(explicit || project.company || project.wallet || project.issuer_key).template_key
}

/** Lines still being typed stay on the paper with a zero amount instead of hiding the whole preview. */
export function previewTotals(document: ProjectDocumentDraft | ProjectDocumentRecord, templateKey: TemplateKey): DocumentTotals {
  if ('status' in document && document.status !== 'draft') return document.totals
  if (document.type === 'receipt') return calculateDocumentTotals(document)
  const policy = commercialPolicy(templateKey)
  const single = (line: DocumentLineInput): CalculatedDocumentLine => {
    try {
      const clean = normalizeCommercialLine(line, policy)
      return calculateDocumentTotals({ ...document, lines: [clean], discount_mode: 'none', tax_percent: '0' }).lines[0]
    } catch { return { ...line, gross: 0, discount: 0, total: 0 } }
  }
  const lines = document.lines.map(single)
  const subtotal = lines.reduce((sum, line) => sum + line.total, 0)
  const summed = { id: 'sum', description: 'Total', quantity: '1', unit: 'unit', unit_price: subtotal, discount_percent: '0' }
  try { return { ...calculateDocumentTotals({ ...document, lines: [summed] }), lines } }
  catch { return { lines, subtotal, document_discount: 0, taxable_base: subtotal, tax: 0, total: subtotal } }
}
