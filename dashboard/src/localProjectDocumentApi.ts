import { calculateInstallmentSchedule } from './commercialFlow'
import type { ExpenseClassification, IdealBasis, ProjectDocumentApi, ProjectDocumentCommand, ProjectDocumentSession } from './projectDocumentApi'
import type { ProjectQuotationApi } from './projectQuotationApi'
import {
  calculateDocumentTotals,
  createEmptyDocumentDraft,
  validateDocumentDraft,
  type ProjectDocumentCapabilities,
  type ProjectDocumentDraft,
  type ProjectDocumentRecord,
  type ProjectPaymentSummary,
  type ProjectQuotation,
  type ProjectQuotationValues,
  type ReceiptAllocation,
  type ReceiptOptions,
} from './projectDocuments'
import { localPaymentAllocations, localPaymentAvailable, type FinanceTransaction, type FinanceWorkspace } from './financeWorkspace'
import { localProjectPdf } from './localProjectPdf'

const STORAGE_KEY = 'hollawall-finance-local-project-documents-v1'
const CLASSIFICATIONS_KEY = 'hollawall-finance-local-expense-classifications-v1'
const CAPABILITIES: ProjectDocumentCapabilities = {
  projectWrites: true,
  documentWrites: true,
  transactionCorrections: false,
  transactionReversals: false,
  hardDelete: false,
}

interface LocalDocumentState {
  version: 1
  documents: ProjectDocumentRecord[]
  quotations: ProjectQuotation[]
}

function emptyState(): LocalDocumentState {
  return { version: 1, documents: [], quotations: [] }
}

function readState() {
  const raw = localStorage.getItem(STORAGE_KEY)
  if (raw === null) return emptyState()
  try {
    const parsed = JSON.parse(raw) as Partial<LocalDocumentState> | null
    if (parsed?.version === 1 && Array.isArray(parsed.documents) && Array.isArray(parsed.quotations)) return parsed as LocalDocumentState
  } catch { /* Preserve invalid data for recovery. */ }
  throw new Error('Data dokumen lokal tidak bisa dibaca. Data lama tidak dihapus.')
}

export function localProjectHasDocuments(projectId: string) {
  const state = readState()
  return state.documents.some((item) => item.project_id === projectId) || state.quotations.some((item) => item.project_id === projectId)
}

function writeState(state: LocalDocumentState) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  return state
}

function id() {
  return crypto.randomUUID()
}

function command<T>(result: () => T): ProjectDocumentCommand<T> {
  const idempotencyKey = id().replaceAll('-', '')
  return { idempotencyKey, payload: {}, submit: async () => result() }
}

function documentRecord(draft: ProjectDocumentDraft, current?: ProjectDocumentRecord): ProjectDocumentRecord {
  const clean = validateDocumentDraft(draft)
  const now = new Date().toISOString()
  return {
    ...clean,
    id: current?.id ?? id(),
    status: current?.status ?? 'draft',
    number: current?.number ?? null,
    currency: 'IDR',
    totals: calculateDocumentTotals(clean),
    lock_version: (current?.lock_version ?? 0) + 1,
    revised_from_id: current?.revised_from_id ?? null,
    superseded_by_id: current?.superseded_by_id ?? null,
    void_reason: current?.void_reason ?? null,
    issued_at: current?.issued_at ?? null,
    created_at: current?.created_at ?? now,
    updated_at: now,
  }
}

function allocationMatches(allocation: ReceiptAllocation, transactionId: string) {
  return allocation.source_key === transactionId || allocation.transaction_id === transactionId
}

/** The part of an income that no invoice claims: neither when it was recorded nor through a receipt. */
function looseAmount(row: FinanceTransaction, receipts: ProjectDocumentRecord[]) {
  const linked = new Set(localPaymentAllocations(row).map((entry) => entry.invoice_id))
  const used = receipts.filter((receipt) => !linked.has(receipt.applies_to_invoice_id ?? '')).flatMap((receipt) => receipt.allocations).filter((item) => allocationMatches(item, row.id)).reduce((sum, item) => sum + item.amount, 0)
  return Math.max(0, localPaymentAvailable(row) - used)
}

function validateReceipt(draft: ProjectDocumentDraft, state: LocalDocumentState, workspace: Readonly<FinanceWorkspace>) {
  if (draft.type !== 'receipt') return
  const invoice = draft.applies_to_invoice_id && state.documents.find((item) => item.id === draft.applies_to_invoice_id && item.project_id === draft.project_id && item.type === 'invoice' && item.status === 'issued')
  if (draft.applies_to_invoice_id && !invoice) throw new Error('Invoice tidak tersedia untuk Project ini.')
  const seen = new Set<string>()
  for (const allocation of draft.allocations) {
    const row = workspace.transactions.find((item) => item.project_id === draft.project_id && item.direction === 'income' && allocationMatches(allocation, item.id))
    if (!row || (allocation.transaction_id && allocation.source_key && allocation.transaction_id !== allocation.source_key)) throw new Error('Transaksi kuitansi tidak ditemukan. Pilih ulang pembayaran.')
    if (seen.has(row.id)) throw new Error('Pembayaran yang sama tidak bisa dipilih dua kali.')
    seen.add(row.id)
    const invoiceLinks = localPaymentAllocations(row)
    const linkedInvoice = invoiceLinks.find((entry) => entry.invoice_id === draft.applies_to_invoice_id)
    const otherReceipts = state.documents.filter((item) => item.id !== draft.id && item.project_id === draft.project_id && item.type === 'receipt' && (item.status === 'issued' || item.status === 'draft'))
    if (draft.applies_to_invoice_id && !linkedInvoice && allocation.amount > looseAmount(row, otherReceipts)) throw new Error('Pemasukan ini sudah terhubung ke invoice lain.')
    if (linkedInvoice) {
      const usedForInvoice = state.documents.filter((item) => item.id !== draft.id && item.project_id === draft.project_id && item.type === 'receipt' && item.applies_to_invoice_id === draft.applies_to_invoice_id && (item.status === 'issued' || item.status === 'draft')).flatMap((item) => item.allocations).filter((item) => allocationMatches(item, row.id)).reduce((sum, item) => sum + item.amount, 0)
      if (allocation.amount > linkedInvoice.amount - usedForInvoice) throw new Error('Nominal kuitansi melebihi pembayaran yang dialokasikan ke invoice ini.')
    }
    const used = state.documents.filter((item) => item.id !== draft.id && item.project_id === draft.project_id && item.type === 'receipt' && (item.status === 'issued' || item.status === 'draft')).flatMap((item) => item.allocations).filter((item) => allocationMatches(item, row.id)).reduce((sum, item) => sum + item.amount, 0)
    if (!Number.isFinite(allocation.amount) || allocation.amount <= 0 || allocation.amount > row.amount - used) throw new Error('Nominal kuitansi melebihi pembayaran yang tersedia.')
  }
}

export function localTransactionHasReceipt(projectId: string, transactionId: string): boolean {
  return readState().documents.some((item) => item.project_id === projectId && item.type === 'receipt' &&
    (item.status === 'draft' || item.status === 'issued') && item.allocations.some((allocation) => allocationMatches(allocation, transactionId)))
}

function paymentSummary(projectId: string, workspace: Readonly<FinanceWorkspace>): ProjectPaymentSummary {
  const documents = readState().documents.filter((item) => item.project_id === projectId)
  const invoices = documents.filter((item) => item.type === 'invoice' && item.status === 'issued')
  const receipts = documents.filter((item) => item.type === 'receipt' && item.status === 'issued')
  const transactions = workspace.transactions.filter((row) => row.project_id === projectId && row.direction === 'income')
  const transactionsById = new Map(transactions.map((row) => [row.id, row]))
  let localReviewNeeded = false
  const receiptUsage = new Map<string, number>()
  const invoiceReceiptUsage = new Map<string, number>()
  for (const receipt of receipts) for (const allocation of receipt.allocations) {
    const bySource = transactionsById.get(allocation.source_key)
    const byId = transactionsById.get(allocation.transaction_id)
    const row = bySource ?? byId
    if (!row || (bySource && byId && bySource !== byId) || !Number.isSafeInteger(allocation.amount) || allocation.amount <= 0) { localReviewNeeded = true; continue }
    const total = (receiptUsage.get(row.id) ?? 0) + allocation.amount
    if (total > row.amount) localReviewNeeded = true
    const links = localPaymentAllocations(row)
    const linkedInvoice = links.find((entry) => entry.invoice_id === receipt.applies_to_invoice_id)
    if (linkedInvoice) {
      const key = `${row.id}:${linkedInvoice.invoice_id}`
      const used = (invoiceReceiptUsage.get(key) ?? 0) + allocation.amount
      if (used > linkedInvoice.amount) localReviewNeeded = true
      invoiceReceiptUsage.set(key, used)
    }
    else if (links.length && receipt.applies_to_invoice_id) {
      const key = `${row.id}:loose`
      const used = (invoiceReceiptUsage.get(key) ?? 0) + allocation.amount
      if (used > localPaymentAvailable(row)) localReviewNeeded = true
      invoiceReceiptUsage.set(key, used)
    }
    if (receipt.applies_to_invoice_id && !invoices.some((invoice) => invoice.id === receipt.applies_to_invoice_id)) localReviewNeeded = true
    receiptUsage.set(row.id, total)
  }
  const invoicePaid = new Map(invoices.map((invoice) => [invoice.id, 0]))
  const allocateInvoice = (invoiceId: string | null, amount: number) => {
    const invoice = invoices.find((item) => item.id === invoiceId)
    if (!invoice) return
    const paid = invoicePaid.get(invoice.id) ?? 0
    invoicePaid.set(invoice.id, paid + Math.min(amount, Math.max(0, invoice.totals.total - paid)))
  }
  let paidTotal = 0
  for (const transaction of transactions) {
    paidTotal += transaction.amount
    const links = localPaymentAllocations(transaction)
    if (links.some((entry) => !entry.invoice_id || !Number.isSafeInteger(entry.amount) || entry.amount <= 0) || new Set(links.map((entry) => entry.invoice_id)).size !== links.length || links.reduce((sum, entry) => sum + entry.amount, 0) > transaction.amount) { localReviewNeeded = true; continue }
    for (const link of links) allocateInvoice(link.invoice_id, link.amount)
  }
  const receiptAmounts = new Map<string, number>()
  for (const receipt of receipts) {
    for (const allocation of receipt.allocations) {
      const bySource = transactionsById.get(allocation.source_key)
      const byId = transactionsById.get(allocation.transaction_id)
      if (bySource && byId && bySource !== byId) continue
      const transaction = bySource ?? byId
      if (!transaction || localPaymentAllocations(transaction).some((entry) => entry.invoice_id === receipt.applies_to_invoice_id) || !Number.isFinite(allocation.amount) || allocation.amount <= 0) continue
      const alreadyAllocated = receiptAmounts.get(transaction.id) ?? 0
      const amount = Math.min(allocation.amount, Math.max(0, localPaymentAvailable(transaction) - alreadyAllocated))
      receiptAmounts.set(transaction.id, alreadyAllocated + amount)
      allocateInvoice(receipt.applies_to_invoice_id, amount)
    }
  }
  const invoicedTotal = invoices.reduce((sum, item) => sum + item.totals.total, 0)
  const invoiceRows = invoices.map((item) => {
    const paid = invoicePaid.get(item.id) ?? 0
    const outstanding = Math.max(0, item.totals.total - paid)
    return {
      invoice_id: item.id,
      invoice_kind: item.invoice_kind ?? 'PROGRESS' as const,
      official_number: item.number ?? 'Draf',
      due_date: item.due_date,
      invoice_total: item.totals.total,
      paid_total: paid,
      outstanding,
      payment_status: outstanding === 0 ? 'PAID' as const : paid > 0 ? 'PARTIALLY_PAID' as const : 'UNPAID' as const,
    }
  })
  const activeContracts = documents.filter((item) => item.type === 'sales_order' && item.status === 'issued')
  if (activeContracts.length > 1) localReviewNeeded = true
  const contractTotal = activeContracts.length === 1 ? activeContracts[0].totals.total : null
  const outstanding = contractTotal === null ? null : Math.max(0, contractTotal - paidTotal)
  const unappliedTotal = Math.max(0, paidTotal - invoiceRows.reduce((sum, item) => sum + item.paid_total, 0))
  return {
    project_id: projectId,
    local_review_needed: localReviewNeeded,
    contract_total: contractTotal,
    invoiced_total: invoicedTotal,
    unbilled_total: contractTotal === null ? null : Math.max(0, contractTotal - invoicedTotal),
    paid_total: paidTotal,
    contract_outstanding: outstanding,
    overpaid_total: contractTotal === null ? 0 : Math.max(0, paidTotal - contractTotal),
    unapplied_total: unappliedTotal,
    payment_status: contractTotal === null ? 'NOT_CONTRACTED' : outstanding === 0 ? 'PAID' : paidTotal > 0 ? 'PARTIALLY_PAID' : 'UNPAID',
    invoices: invoiceRows,
  }
}

/** Same precedence as the server: issued Sales Order, accepted quotation, then the latest open quotation. */
function localIdealBasis(projectId: string): IdealBasis | null {
  const state = readState()
  const order = state.documents.find((item) => item.project_id === projectId && item.type === 'sales_order' && item.status === 'issued' && item.totals.total > 0)
  if (order) return { source: 'sales_order', amount: order.totals.total, version: null, number: order.number ?? null }
  const quotations = state.quotations.filter((item) => item.project_id === projectId).sort((a, b) => b.version - a.version)
  for (const status of ['accepted', 'sent', 'draft'] as const) {
    const quotation = quotations.find((item) => item.status === status && item.amount > 0)
    if (quotation) return { source: `quotation_${status}`, amount: quotation.amount, version: quotation.version, number: quotation.official_number ?? null }
  }
  return null
}

export function createLocalProjectDocumentApis(getWorkspace: () => Readonly<FinanceWorkspace>): {
  documentApi: ProjectDocumentApi
  quotationApi: ProjectQuotationApi
  session: ProjectDocumentSession
} {
  const ensureSalesOrder = (projectId: string) => {
    const state = readState()
    if (state.documents.some((item) => item.project_id === projectId && item.type === 'sales_order' && (item.status === 'draft' || item.status === 'issued'))) return state
    const project = getWorkspace().projects.find((item) => item.id === projectId)
    if (!project) return state
    const draft = createEmptyDocumentDraft(projectId, 'sales_order', new Date().toISOString().slice(0, 10))
    draft.client_signatory = project.client
    draft.lines = [{
      ...draft.lines[0],
      description: project.name,
      quantity: '1',
      unit: 'kontrak',
      unit_price: project.contract_value ?? 0,
    }]
    const salesOrder = documentRecord(draft)
    return writeState({ ...state, documents: [salesOrder, ...state.documents] })
  }
  const documentApi = {
    async listProjects() { return { projects: [], capabilities: CAPABILITIES } },
    async getProject() { throw new Error('Project dikelola dari ruang kerja lokal.') },
    createProject() { throw new Error('Project dikelola dari ruang kerja lokal.') },
    updateProject() { throw new Error('Project dikelola dari ruang kerja lokal.') },
    setProjectStatus() { throw new Error('Project dikelola dari ruang kerja lokal.') },
    deleteProject() { throw new Error('Project dikelola dari ruang kerja lokal.') },
    async listDocuments(projectId: string) {
      return { documents: ensureSalesOrder(projectId).documents.filter((item) => item.project_id === projectId), capabilities: CAPABILITIES }
    },
    async getPaymentSummary(projectId: string) { return paymentSummary(projectId, getWorkspace()) },
    async listExpenseClassifications(projectId: string) {
      const rows = JSON.parse(localStorage.getItem(CLASSIFICATIONS_KEY) ?? '[]') as Array<ExpenseClassification & { project_id: string }>
      return rows.filter((row) => row.project_id === projectId)
    },
    classifyExpense(projectId: string, sourceKey: string, classification: ExpenseClassification['classification'], expectedSource: { amount: number; date: string; description: string; category: string | null }) {
      return command(() => {
        const rows = JSON.parse(localStorage.getItem(CLASSIFICATIONS_KEY) ?? '[]') as Array<ExpenseClassification & { project_id: string }>
        const row = { project_id: projectId, source_key: sourceKey, classification, ...expectedSource }
        localStorage.setItem(CLASSIFICATIONS_KEY, JSON.stringify([...rows.filter((item) => item.project_id !== projectId || item.source_key !== sourceKey), row]))
        return row
      })
    },
    async getReceiptOptions(projectId: string): Promise<ReceiptOptions> {
      const summary = paymentSummary(projectId, getWorkspace())
      const receipts = readState().documents.filter((item) => item.project_id === projectId && item.type === 'receipt' && (item.status === 'draft' || item.status === 'issued'))
      const transactions = getWorkspace().transactions.filter((row) => row.project_id === projectId && row.direction === 'income').map((row) => {
        const available = Math.max(0, row.amount - receipts.flatMap((receipt) => receipt.allocations).filter((allocation) => allocationMatches(allocation, row.id)).reduce((sum, allocation) => sum + allocation.amount, 0))
        const links = localPaymentAllocations(row)
        const loose = looseAmount(row, receipts)
        const invoiceAvailable: Record<string, number> = Object.fromEntries(summary.invoices.map((item) => [item.invoice_id, Math.min(loose, item.outstanding)]))
        for (const link of links) {
          const used = receipts.filter((receipt) => receipt.applies_to_invoice_id === link.invoice_id).flatMap((receipt) => receipt.allocations).filter((allocation) => allocationMatches(allocation, row.id)).reduce((sum, allocation) => sum + allocation.amount, 0)
          invoiceAvailable[link.invoice_id] = Math.max(0, Math.min(available, link.amount - used))
        }
        return { transaction_id: row.id, source_key: row.id, amount: row.amount, available_amount: available, invoice_available_amounts: invoiceAvailable, description: row.notes, transaction_date: row.date }
      }).filter((row) => row.available_amount > 0)
      return { invoices: summary.invoices, transactions }
    },
    async getDocument(documentId: string) {
      const found = readState().documents.find((item) => item.id === documentId)
      if (!found) throw new Error('Dokumen tidak ditemukan.')
      return found
    },
    createDocument(draft: ProjectDocumentDraft) {
      return command(() => {
        const state = readState()
        validateReceipt(draft, state, getWorkspace())
        const saved = documentRecord(draft)
        writeState({ ...state, documents: [saved, ...state.documents] })
        return saved
      })
    },
    updateDocument(documentId: string, draft: ProjectDocumentDraft) {
      return command(() => {
        const state = readState()
        const current = state.documents.find((item) => item.id === documentId)
        if (!current) throw new Error('Dokumen tidak ditemukan.')
        if (current.status !== 'draft') throw new Error('Hanya draf yang bisa diubah.')
        validateReceipt({ ...draft, id: current.id }, state, getWorkspace())
        const saved = documentRecord(draft, current)
        writeState({ ...state, documents: state.documents.map((item) => item.id === documentId ? saved : item) })
        return saved
      })
    },
    issueDocument(documentId: string) {
      return command(() => {
        const state = readState()
        const current = state.documents.find((item) => item.id === documentId)
        if (!current) throw new Error('Dokumen tidak ditemukan.')
        if (current.status !== 'draft') throw new Error('Hanya draf yang bisa diterbitkan.')
        validateReceipt(current, state, getWorkspace())
        if (current.type === 'sales_order' && state.documents.some((item) => item.id !== current.id && item.project_id === current.project_id && item.type === 'sales_order' && item.status === 'issued')) throw new Error('Project ini sudah memiliki kontrak terbit. Buat revisi dari kontrak yang ada.')
        const now = new Date().toISOString()
        const prefix = current.type === 'invoice' ? 'INV' : current.type === 'receipt' ? 'KWT' : 'SO'
        const numberPrefix = `${prefix}/LOCAL/${new Date().getFullYear()}/`
        const sequence = state.documents.reduce((max, item) => {
          const suffix = item.number?.startsWith(numberPrefix) ? item.number.slice(numberPrefix.length) : ''
          return /^\d+$/.test(suffix) ? Math.max(max, Number(suffix)) : max
        }, 0) + 1
        const saved = { ...current, status: 'issued' as const, number: `${numberPrefix}${String(sequence).padStart(4, '0')}`, issued_at: now, updated_at: now, lock_version: current.lock_version + 1 }
        writeState({ ...state, documents: state.documents.map((item) => item.id === documentId ? saved : item) })
        return saved
      })
    },
    voidDocument(documentId: string, reason: string) {
      return command(() => {
        const state = readState()
        const current = state.documents.find((item) => item.id === documentId)
        if (!current) throw new Error('Dokumen tidak ditemukan.')
        if (current.status !== 'issued' && current.status !== 'draft') throw new Error('Dokumen ini sudah tidak aktif.')
        if (!reason.trim()) throw new Error('Alasan pembatalan harus diisi.')
        const saved = { ...current, status: 'void' as const, void_reason: reason, updated_at: new Date().toISOString(), lock_version: current.lock_version + 1 }
        writeState({ ...state, documents: state.documents.map((item) => item.id === documentId ? saved : item) })
        return saved
      })
    },
    reviseDocument(documentId: string) {
      return command(() => {
        const state = readState()
        const current = state.documents.find((item) => item.id === documentId)
        if (!current) throw new Error('Dokumen tidak ditemukan.')
        const revision = documentRecord({ ...current, id: null }, { ...current, id: id(), status: 'draft', number: null, issued_at: null, revised_from_id: current.id, created_at: new Date().toISOString(), lock_version: 0 })
        const superseded = { ...current, status: 'superseded' as const, superseded_by_id: revision.id }
        writeState({ ...state, documents: [revision, ...state.documents.map((item) => item.id === documentId ? superseded : item)] })
        return revision
      })
    },
    async downloadDocument(documentId: string) {
      const document = readState().documents.find((item) => item.id === documentId)
      const project = getWorkspace().projects.find((item) => item.id === document?.project_id)
      if (!document || !project) throw new Error('Dokumen atau Project tidak ditemukan.')
      return localProjectPdf(project, document)
    },
  } as unknown as ProjectDocumentApi

  documentApi.getIdealTargets = async (projectId) => ({ project_id: projectId, targets: { A: {}, B: {}, C: {} }, lock_version: 0, basis: localIdealBasis(projectId) })

  const quotationApi: ProjectQuotationApi = {
    async list(projectId) { return readState().quotations.filter((item) => item.project_id === projectId) },
    async create(projectId, values) {
      const state = readState()
      const now = new Date().toISOString()
      const saved: ProjectQuotation = {
        id: id(), project_id: projectId, version: Math.max(0, ...state.quotations.filter((item) => item.project_id === projectId).map((item) => item.version)) + 1,
        canva_url: '', status: 'draft', channel: 'other', negotiation_notes: null, ...values,
        sent_at: null, decided_at: null, sales_order_id: null, dp_invoice_id: null, created_at: now, updated_at: now, lock_version: 1,
      }
      writeState({ ...state, quotations: [saved, ...state.quotations] })
      return saved
    },
    async saveDraft(item, values) {
      const state = readState()
      const saved = { ...item, ...values, updated_at: new Date().toISOString(), lock_version: item.lock_version + 1 }
      writeState({ ...state, quotations: state.quotations.map((entry) => entry.id === item.id ? saved : entry) })
      return saved
    },
    async revise(item, values) {
      const state = readState()
      const now = new Date().toISOString()
      const saved = { ...item, ...values, id: id(), version: Math.max(...state.quotations.filter((entry) => entry.project_id === item.project_id).map((entry) => entry.version)) + 1, status: 'draft' as const, sent_at: null, decided_at: null, created_at: now, updated_at: now, lock_version: 1 }
      writeState({ ...state, quotations: [saved, ...state.quotations] })
      return saved
    },
    async transition(item, status, note) {
      const state = readState()
      const now = new Date().toISOString()
      const saved = { ...item, status, negotiation_notes: note || item.negotiation_notes, sent_at: status === 'sent' ? now : item.sent_at, decided_at: status === 'rejected' ? now : item.decided_at, updated_at: now, lock_version: item.lock_version + 1 }
      writeState({ ...state, quotations: state.quotations.map((entry) => entry.id === item.id ? saved : entry) })
      return saved
    },
    async deal(item, setup) {
      const state = readState()
      const now = new Date().toISOString()
      const schedule = calculateInstallmentSchedule(item.amount, setup.dp_percent, setup.remaining_installments)
      const salesOrderId = setup.sales_order_id
      const dpDraft: ProjectDocumentDraft = {
        id: null, project_id: item.project_id, type: 'invoice', invoice_kind: 'DP', applies_to_invoice_id: null,
        issue_date: now.slice(0, 10), due_date: now.slice(0, 10), valid_until: null, notes: `DP quotation versi ${item.version}`,
        payment_terms: '', prepared_by: '', client_signatory: item.recipient_name ?? '', project_image_url: item.project_image_url ?? null,
        lines: [{ id: id(), description: `DP ${setup.dp_percent}%`, quantity: '1', unit: 'termin', unit_price: schedule[0].amount, discount_percent: '0' }],
        discount_mode: 'none', discount_value: '0', tax_percent: '0', allocations: [],
      }
      const dpInvoice = documentRecord(dpDraft)
      const saved = { ...item, status: 'accepted' as const, accepted_snapshot: { version: item.version, amount: item.amount, accepted_at: now, subject: item.subject, lines: item.lines, deposit_percent: setup.dp_percent }, installment_schedule: schedule, sales_order_id: salesOrderId, dp_invoice_id: dpInvoice.id, decided_at: now, updated_at: now, lock_version: item.lock_version + 1 }
      const salesOrder = state.documents.find((entry) => entry.id === salesOrderId)
      const acceptedSalesOrder = salesOrder ? documentRecord({
        ...salesOrder,
        lines: item.lines?.length ? item.lines : salesOrder.lines,
        project_image_url: item.project_image_url ?? salesOrder.project_image_url,
        payment_terms: item.payment_terms ?? salesOrder.payment_terms,
        notes: item.content_notes ?? salesOrder.notes,
        discount_mode: item.discount_mode ?? salesOrder.discount_mode,
        discount_value: item.discount_value ?? salesOrder.discount_value,
        tax_percent: item.tax_percent ?? salesOrder.tax_percent,
      }, salesOrder) : null
      writeState({
        ...state,
        documents: [dpInvoice, ...state.documents.map((entry) => entry.id === salesOrderId && acceptedSalesOrder ? acceptedSalesOrder : entry)],
        quotations: state.quotations.map((entry) => entry.id === item.id ? saved : entry),
      })
      return { quotation: saved, sales_order_id: salesOrderId, dp_invoice_id: dpInvoice.id, installment_schedule: schedule }
    },
    async download(item) {
      const project = getWorkspace().projects.find((entry) => entry.id === item.project_id)
      if (!project) throw new Error('Project tidak ditemukan.')
      return localProjectPdf(project, item)
    },
  }

  return { documentApi, quotationApi, session: { csrfToken: 'local-project-session-token', capabilities: CAPABILITIES } }
}
