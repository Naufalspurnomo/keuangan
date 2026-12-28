import type { ProjectDocumentRecord, ProjectQuotation, QuotationInstallment } from './projectDocuments'

export const MAX_INSTALLMENTS = 24

const WORDS = ['', 'satu', 'dua', 'tiga', 'empat', 'lima', 'enam', 'tujuh', 'delapan', 'sembilan', 'sepuluh', 'sebelas']
const SCALES: Array<[number, number, string]> = [
  [100, 10, 'puluh'], [1000, 100, 'ratus'], [1e6, 1000, 'ribu'], [1e9, 1e6, 'juta'], [1e12, 1e9, 'miliar'], [1e15, 1e12, 'triliun'],
]

/** Spells a rupiah amount the way the receipt PDF does. */
export function amountWords(value: number): string {
  if (value < 12) return WORDS[value] ?? ''
  if (value < 20) return `${WORDS[value - 10]} belas`
  const scale = SCALES.find(([limit]) => value < limit)
  if (!scale) return value.toLocaleString('id-ID')
  const [, divisor, unit] = scale
  const head = Math.floor(value / divisor)
  const spoken = head === 1 && (divisor === 100 || divisor === 1000) ? `se${unit}` : `${amountWords(head)} ${unit}`
  return `${spoken} ${amountWords(value % divisor)}`.trim()
}

export function calculateInstallmentSchedule(total: number, dpPercent: number, remainingInstallments: number): QuotationInstallment[] {
  if (!Number.isSafeInteger(total) || total <= 0) throw new Error('Total quotation harus lebih dari nol, tanpa koma.')
  if (!Number.isFinite(dpPercent) || dpPercent <= 0 || dpPercent >= 100) throw new Error('DP harus lebih dari 0% dan kurang dari 100%.')
  if (!Number.isInteger(remainingInstallments) || remainingInstallments < 1 || remainingInstallments > MAX_INSTALLMENTS) {
    throw new Error(`Jumlah pelunasan minimal 1 dan maksimal ${MAX_INSTALLMENTS}.`)
  }
  const dp = Math.round(total * dpPercent / 100)
  const remaining = total - dp
  const base = Math.floor(remaining / remainingInstallments)
  const remainder = remaining - base * remainingInstallments
  return [
    { sequence: 1, kind: 'DP', label: `DP ${dpPercent}%`, amount: dp, percent: dpPercent },
    ...Array.from({ length: remainingInstallments }, (_, index) => ({
      sequence: index + 2,
      kind: 'INSTALLMENT' as const,
      label: `Pelunasan ${index + 1}`,
      amount: base + (index < remainder ? 1 : 0),
    })),
  ]
}

export function installmentLabel(entry: QuotationInstallment, schedule: QuotationInstallment[]) {
  if (entry.kind === 'DP') return entry.label
  return entry.sequence === schedule.length ? 'Pelunasan' : `Termin ${entry.sequence}`
}

/** Invoices that still claim part of the deal. A draft revision never counts beside the invoice it replaces. */
export function activeInvoices(documents: ProjectDocumentRecord[]) {
  const issued = new Set(documents.filter((item) => item.status === 'issued').map((item) => item.id))
  return documents.filter((item) => item.type === 'invoice' && (item.status === 'issued'
    || (item.status === 'draft' && !(item.revised_from_id && issued.has(item.revised_from_id)))))
}

export interface PlannedInvoice {
  key: string
  label: string
  amount: number
  final: boolean
}

/** Suggestions for what is left to bill, following the deposit on the quotation. */
export function plannedInvoices(dealTotal: number | null, documents: ProjectDocumentRecord[], schedule: QuotationInstallment[]): PlannedInvoice[] {
  if (!dealTotal) return []
  const invoices = activeInvoices(documents)
  if (invoices.some((item) => item.invoice_kind === 'FINAL')) return []
  let left = dealTotal - invoices.reduce((sum, item) => sum + item.totals.total, 0)
  if (left <= 0) return []
  const planned: PlannedInvoice[] = []
  for (const entry of [...schedule].reverse()) {
    if (left <= 0) break
    if (entry.kind === 'DP' && invoices.some((item) => item.invoice_kind === 'DP')) break
    const amount = Math.min(left, entry.amount)
    if (amount <= 0) continue
    planned.unshift({ key: `termin-${entry.sequence}`, label: installmentLabel(entry, schedule), amount, final: false })
    left -= amount
  }
  if (left > 0) planned.unshift({ key: 'rest', label: 'Sisa tagihan', amount: left, final: false })
  // Only the last open instalment is offered as the settlement invoice.
  if (planned.length === 1 && !invoices.some((item) => item.status === 'draft')) planned[0].final = true
  return planned
}

/**
 * The quotation invoices are billed against. A Sales Order issued before
 * quotations became editable still counts until a quotation is saved after it.
 */
export function billingQuotation(quotations: ProjectQuotation[], documents: ProjectDocumentRecord[]) {
  const ordered = legacyOrder(documents)?.issued_at
  return [...quotations]
    .sort((left, right) => right.version - left.version)
    .find((item) => (item.status === 'draft' || item.status === 'sent' || item.status === 'accepted') && item.amount > 0
      && (!ordered || Date.parse(item.updated_at) > Date.parse(ordered))) ?? null
}

export function legacyOrder(documents: ProjectDocumentRecord[]) {
  return documents.find((item) => item.type === 'sales_order' && item.status === 'issued') ?? null
}
