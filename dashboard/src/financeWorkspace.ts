import { seedDemoFinanceWorkspace } from './demoFinanceFixtures'
import { PROJECT_STATUSES as PROJECT_STATUS_VALUES, visibleProjectStatus, type ProjectStatus as SharedProjectStatus } from './projectStatus'

export const WALLETS = ['CV HB', 'TX SBY', 'TX Bali'] as const
export type WalletId = typeof WALLETS[number]

export const COMPANIES = ['Holla', 'Hojja', 'Texturin Surabaya', 'Texturin Bali'] as const
export type CompanyId = typeof COMPANIES[number]

export const PROJECT_STATUSES = PROJECT_STATUS_VALUES
export type ProjectStatus = SharedProjectStatus
export type TransactionDirection = 'income' | 'expense'
export type TransactionScope = 'project' | 'office'

export const OFFICE_CATEGORIES = ['Listrik & utilitas', 'Sewa & fasilitas', 'Gaji & honor', 'Peralatan kantor', 'Transportasi', 'Administrasi', 'Lainnya'] as const
export type OfficeCategory = typeof OFFICE_CATEGORIES[number]

export const COMPANY_WALLET: Record<CompanyId, WalletId> = {
  Holla: 'CV HB',
  Hojja: 'CV HB',
  'Texturin Surabaya': 'TX SBY',
  'Texturin Bali': 'TX Bali',
}

export const WALLET_COMPANIES: Record<WalletId, readonly CompanyId[]> = {
  'CV HB': ['Holla', 'Hojja'],
  'TX SBY': ['Texturin Surabaya'],
  'TX Bali': ['Texturin Bali'],
}

export interface FinanceProject {
  id: string
  name: string
  company: CompanyId
  wallet: WalletId
  status: ProjectStatus
  started_on: string
  completed_on: string | null
  client: string
  /** Local/demo client details mirror the production Project registry. */
  client_company?: string
  /** Source of a project in the local demo workspace. */
  referral_name?: string
  client_address?: string
  client_contact?: string
  contract_value: number | null
  notes: string
  created_at: string
  updated_at: string
  /** Canonical identity from the live snapshot; never inferred from a route id. */
  presensi_project_id?: string
  /** Exact backend write identifiers. Absent means writes for this project fail closed. */
  write_mapping?: {
    wallet: string
    company: string
    project: string
  }
}

export interface LocalContractPayment {
  invoice_id: string | null
  invoice_amount?: number
  additional_allocations?: Array<{ invoice_id: string; amount: number }>
}

export interface FinanceTransaction {
  id: string
  date: string
  direction: TransactionDirection
  amount: number
  /** Biaya admin hanya breakdown tampilan; amount tetap nominal ledger. */
  admin_fee?: number
  /** Person who purchased materials, stored only in the local demo. */
  purchased_by?: string
  /** Explicit project payment association for the local demo. */
  contract_payment?: LocalContractPayment | null
  scope: TransactionScope
  wallet: WalletId
  company: CompanyId | null
  project_id: string | null
  canonical_transaction_id?: string | null
  canonical_transaction_root_id?: string | null
  transaction_version?: number | null
  office_category: OfficeCategory | null
  category?: string | null
  recorded_by?: string | null
  input_source?: string | null
  evidence_source?: 'manual' | 'message' | 'media_ocr'
  ocr_mode?: string | null
  ocr_confidence?: string | null
  notes: string
  created_at: string
  updated_at: string
}

export interface FinanceAuditEvent {
  id: string
  action: 'create' | 'update' | 'delete' | 'reset'
  entity: 'project' | 'transaction' | 'debt' | 'workspace'
  entity_id: string
  at: string
  summary: string
}

export interface FinanceDebt {
  id: string
  date: string
  borrower: WalletId
  lender: WalletId
  amount: number
  repaid: number
  version?: number
  due_at?: string | null
  events?: FinanceDebtEvent[]
  /** Canonical project identity. Absent means the debt is not project-linked. */
  project_id?: string | null
  notes: string
  created_at: string
  updated_at: string
}

export interface FinanceDebtEvent {
  id: string
  event_type: 'disbursement' | 'repayment' | 'correction' | 'reversal'
  amount: number
  occurred_at: string
  corrected_event_type?: 'disbursement' | 'repayment' | null
  corrects_event_id?: string | null
  reverses_event_id?: string | null
}

export interface FinanceWorkspace {
  version: 3
  mode: 'demo' | 'live'
  projects: FinanceProject[]
  transactions: FinanceTransaction[]
  debts: FinanceDebt[]
  audit: FinanceAuditEvent[]
  updated_at: string
  live_wallets?: Array<{ source_key: string; name: string; balance: number }>
  live_cash_trend?: Array<{ month: string; balance: number; net_movement: number }>
  live_cash_balance?: number
  live_source?: string
  live_data_through?: string | null
}

export type ProjectInput = Omit<FinanceProject, 'id' | 'wallet' | 'created_at' | 'updated_at'>
export type TransactionInput = Omit<FinanceTransaction, 'id' | 'wallet' | 'company' | 'created_at' | 'updated_at'> & { wallet?: WalletId; company?: CompanyId | null }
export type TransactionFormInput = Omit<TransactionInput, 'wallet' | 'company'> & {
  wallet?: string
  company?: string | null
  category?: string
}
export type DebtInput = Omit<FinanceDebt, 'id' | 'created_at' | 'updated_at'>

export class FinanceValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FinanceValidationError'
  }
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const nowIso = () => new Date().toISOString()
const uid = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

function requiredText(value: string, label: string) {
  const clean = value.trim()
  if (!clean) throw new FinanceValidationError(`${label} wajib diisi.`)
  return clean
}

function isRealIsoDate(value: string) {
  if (!ISO_DATE.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

function validDate(value: string, label: string) {
  if (!value) throw new FinanceValidationError(`${label} wajib diisi.`)
  if (!isRealIsoDate(value)) throw new FinanceValidationError(`${label} tidak valid.`)
  return value
}

function validAmount(value: number, label: string, nullable = false) {
  if (nullable && value === null) return null
  if (!Number.isSafeInteger(value) || value < 0) throw new FinanceValidationError(`${label} harus berupa rupiah bulat positif.`)
  return value
}

export function sumMoney(values: Iterable<number>, label = 'rupiah') {
  let total = 0
  for (const value of values) {
    if (!Number.isSafeInteger(value)) throw new FinanceValidationError(`${label} berisi nilai di luar batas aman.`)
    const next = total + value
    if (!Number.isSafeInteger(next)) throw new FinanceValidationError(`Total ${label} melebihi batas aman.`)
    total = next
  }
  return total
}

function projectNameTaken(projects: FinanceProject[], input: Pick<FinanceProject, 'name' | 'company'>, exceptId?: string) {
  const name = input.name.trim().toLocaleLowerCase('id-ID')
  return projects.some((project) => project.id !== exceptId && project.company === input.company && project.name.trim().toLocaleLowerCase('id-ID') === name)
}

export function validateProjectInput(input: ProjectInput, projects: FinanceProject[], exceptId?: string): ProjectInput {
  const name = requiredText(input.name, 'Nama Project')
  const client = input.client.trim()
  const client_company = input.client_company?.trim() ?? ''
  const client_address = input.client_address?.trim() ?? ''
  const client_contact = input.client_contact?.trim() ?? ''
  const notes = input.notes.trim()
  const started_on = validDate(input.started_on, 'Tanggal mulai')
  const status = visibleProjectStatus(input.status)
  if (!COMPANIES.includes(input.company)) throw new FinanceValidationError('Perusahaan tidak valid.')
  if (!PROJECT_STATUSES.includes(input.status)) throw new FinanceValidationError('Status Project tidak valid.')
  if (projectNameTaken(projects, { name, company: input.company }, exceptId)) throw new FinanceValidationError('Nama Project sudah dipakai pada perusahaan ini.')
  const completed_on = status === 'completed' ? validDate(input.completed_on ?? '', 'Tanggal selesai') : null
  if (completed_on && completed_on < started_on) throw new FinanceValidationError('Tanggal selesai tidak boleh sebelum tanggal mulai.')
  const contract_value = input.contract_value === null ? null : validAmount(input.contract_value, 'Nilai kontrak', true)
  return { name, company: input.company, status, started_on, completed_on, client, client_company, client_address, client_contact, contract_value, notes, ...(input.referral_name === undefined ? {} : { referral_name: input.referral_name.trim() }) }
}

export function createProject(workspace: FinanceWorkspace, input: ProjectInput): FinanceWorkspace {
  const clean = validateProjectInput({ ...input, status: 'active', completed_on: null }, workspace.projects)
  const at = nowIso()
  const project: FinanceProject = { ...clean, id: uid('prj'), wallet: COMPANY_WALLET[clean.company], created_at: at, updated_at: at }
  return commit(workspace, { projects: [...workspace.projects, project] }, audit('create', 'project', project.id, `Menambah Project ${project.name}`))
}

export function updateProject(workspace: FinanceWorkspace, id: string, input: ProjectInput): FinanceWorkspace {
  const current = workspace.projects.find((project) => project.id === id)
  if (!current) throw new FinanceValidationError('Project tidak ditemukan.')
  const clean = validateProjectInput(input, workspace.projects, id)
  const linkedTransactions = workspace.transactions.filter((row) => row.project_id === id)
  if (linkedTransactions.some((row) => row.date < clean.started_on)) throw new FinanceValidationError('Tanggal mulai Project tidak boleh setelah transaksi pertamanya.')
  const nextProject = { ...current, ...clean, wallet: COMPANY_WALLET[clean.company], updated_at: nowIso() }
  const transactions = workspace.transactions.map((transaction) => transaction.project_id === id
    ? { ...transaction, wallet: nextProject.wallet, company: nextProject.company, updated_at: nowIso() }
    : transaction)
  return commit(workspace, { projects: workspace.projects.map((project) => project.id === id ? nextProject : project), transactions }, audit('update', 'project', id, `Memperbarui Project ${nextProject.name}`))
}

export function deleteProject(workspace: FinanceWorkspace, id: string): FinanceWorkspace {
  const project = workspace.projects.find((item) => item.id === id)
  if (!project) throw new FinanceValidationError('Project tidak ditemukan.')
  if (workspace.transactions.some((transaction) => transaction.project_id === id)) throw new FinanceValidationError('Project masih memiliki transaksi. Hapus atau pindahkan transaksinya lebih dulu.')
  if (workspace.debts.some((debt) => debt.project_id === id)) throw new FinanceValidationError('Project masih memiliki pinjaman terkait.')
  return commit(workspace, { projects: workspace.projects.filter((item) => item.id !== id) }, audit('delete', 'project', id, `Menghapus Project ${project.name}`))
}

export function validateTransactionInput(input: TransactionInput, workspace: FinanceWorkspace): TransactionInput & { wallet: WalletId; company: CompanyId | null } {
  const date = validDate(input.date, 'Tanggal transaksi')
  if (!['income', 'expense'].includes(input.direction)) throw new FinanceValidationError('Jenis transaksi tidak valid.')
  const amount = validAmount(input.amount, 'Jumlah') as number
  const admin_fee = validAmount(input.admin_fee ?? 0, 'Biaya Admin') as number
  if (amount === 0) throw new FinanceValidationError('Jumlah harus lebih dari nol.')
  const notes = requiredText(input.notes, 'Keterangan')
  const purchased_by = input.purchased_by?.trim() || undefined
  if (input.scope === 'project') {
    const project = workspace.projects.find((item) => item.id === input.project_id)
    if (!project) throw new FinanceValidationError('Project wajib dipilih.')
    const status = visibleProjectStatus(project.status)
    if (status === 'cancelled') throw new FinanceValidationError('Project Dibatalkan tidak dapat memiliki transaksi baru.')
    if (date < project.started_on) throw new FinanceValidationError('Tanggal transaksi tidak boleh sebelum Project dimulai.')
    if (input.contract_payment && input.direction !== 'income') throw new FinanceValidationError('Pembayaran klien harus berupa pemasukan.')
    if (input.contract_payment) {
      const allocations = localPaymentAllocations({ amount, contract_payment: input.contract_payment })
      if (allocations.some((entry) => !entry.invoice_id || !Number.isSafeInteger(entry.amount) || entry.amount <= 0) || new Set(allocations.map((entry) => entry.invoice_id)).size !== allocations.length || allocations.reduce((sum, entry) => sum + entry.amount, 0) > amount) throw new FinanceValidationError('Alokasi invoice tidak boleh melebihi jumlah pembayaran.')
    }
    return { ...input, date, amount, admin_fee, notes, purchased_by: input.direction === 'expense' && input.category?.trim().toLocaleLowerCase('id-ID') === 'bahan' ? purchased_by : undefined, wallet: project.wallet, company: project.company, project_id: project.id, office_category: null }
  }
  if (input.scope !== 'office') throw new FinanceValidationError('Aktivitas transaksi tidak valid.')
  if (input.contract_payment) throw new FinanceValidationError('Pembayaran klien harus terhubung ke Project.')
  if (!input.wallet || !WALLETS.includes(input.wallet)) throw new FinanceValidationError('Dompet wajib dipilih.')
  if (!input.office_category || !OFFICE_CATEGORIES.includes(input.office_category)) throw new FinanceValidationError('Kategori biaya kantor wajib dipilih.')
  if (input.direction !== 'expense') throw new FinanceValidationError('Operasional Kantor hanya mencatat pengeluaran.')
  return { ...input, date, amount, admin_fee, notes, wallet: input.wallet, company: null, project_id: null, office_category: input.office_category }
}

export function createTransaction(workspace: FinanceWorkspace, input: TransactionInput): FinanceWorkspace {
  const clean = validateTransactionInput(input, workspace)
  const at = nowIso()
  const transaction: FinanceTransaction = { ...clean, id: uid('trx'), created_at: at, updated_at: at }
  return commit(workspace, { transactions: [...workspace.transactions, transaction] }, audit('create', 'transaction', transaction.id, `Menambah transaksi ${transaction.notes}`))
}

export function updateTransaction(workspace: FinanceWorkspace, id: string, input: TransactionInput): FinanceWorkspace {
  const current = workspace.transactions.find((transaction) => transaction.id === id)
  if (!current) throw new FinanceValidationError('Transaksi tidak ditemukan.')
  const clean = validateTransactionInput(input, workspace)
  const next = { ...current, ...clean, updated_at: nowIso() }
  return commit(workspace, { transactions: workspace.transactions.map((transaction) => transaction.id === id ? next : transaction) }, audit('update', 'transaction', id, `Memperbarui transaksi ${next.notes}`))
}

export function localPaymentAllocations(row: Pick<FinanceTransaction, 'amount' | 'contract_payment'>): Array<{ invoice_id: string; amount: number }> {
  const payment = row.contract_payment
  if (!payment) return []
  return [...(payment.invoice_id ? [{ invoice_id: payment.invoice_id, amount: payment.invoice_amount ?? row.amount }] : []), ...(payment.additional_allocations ?? [])]
}

export function localPaymentAvailable(row: Pick<FinanceTransaction, 'amount' | 'contract_payment'>): number {
  return Math.max(0, row.amount - localPaymentAllocations(row).reduce((sum, entry) => sum + entry.amount, 0))
}

export function linkLocalProjectPayment(workspace: FinanceWorkspace, id: string, invoiceId: string | null, allocationAmount?: number): FinanceWorkspace {
  if (workspace.mode !== 'demo') throw new FinanceValidationError('Penghubungan pembayaran hanya tersedia di demo lokal.')
  const current = workspace.transactions.find((transaction) => transaction.id === id)
  if (!current || current.scope !== 'project' || !current.project_id || current.direction !== 'income') throw new FinanceValidationError('Pemasukan Project tidak ditemukan.')
  let payment: LocalContractPayment
  if (!invoiceId) {
    if (current.contract_payment) throw new FinanceValidationError('Pemasukan sudah terhubung sebagai pembayaran.')
    payment = { invoice_id: null }
  } else {
    const allocations = localPaymentAllocations(current)
    const amount = allocationAmount ?? localPaymentAvailable(current)
    if (allocations.some((item) => item.invoice_id === invoiceId)) throw new FinanceValidationError('Pembayaran sudah terhubung ke invoice ini.')
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > localPaymentAvailable(current)) throw new FinanceValidationError('Alokasi melebihi sisa pembayaran yang tersedia.')
    payment = allocations.length ? { invoice_id: allocations[0].invoice_id, invoice_amount: allocations[0].amount, additional_allocations: [...allocations.slice(1), { invoice_id: invoiceId, amount }] } : { invoice_id: invoiceId, invoice_amount: amount }
  }
  const next = { ...current, contract_payment: payment, updated_at: nowIso() }
  return commit(workspace, { transactions: workspace.transactions.map((transaction) => transaction.id === id ? next : transaction) }, audit('update', 'transaction', id, `Menghubungkan pembayaran ${current.notes}`))
}

export function deleteTransaction(workspace: FinanceWorkspace, id: string): FinanceWorkspace {
  const transaction = workspace.transactions.find((item) => item.id === id)
  if (!transaction) throw new FinanceValidationError('Transaksi tidak ditemukan.')
  return commit(workspace, { transactions: workspace.transactions.filter((item) => item.id !== id) }, audit('delete', 'transaction', id, `Menghapus transaksi ${transaction.notes}`))
}

export function validateDebtInput(input: DebtInput): DebtInput {
  const date = validDate(input.date, 'Tanggal hutang')
  if (!WALLETS.includes(input.borrower) || !WALLETS.includes(input.lender)) throw new FinanceValidationError('Dompet hutang tidak valid.')
  if (input.borrower === input.lender) throw new FinanceValidationError('Dompet peminjam dan pemberi dana harus berbeda.')
  const amount = validAmount(input.amount, 'Jumlah hutang') as number
  const repaid = validAmount(input.repaid, 'Jumlah terbayar') as number
  if (amount === 0) throw new FinanceValidationError('Jumlah hutang harus lebih dari nol.')
  if (repaid > amount) throw new FinanceValidationError('Jumlah terbayar tidak boleh melebihi hutang.')
  return { ...input, date, amount, repaid, notes: requiredText(input.notes, 'Keterangan') }
}

export function createDebt(workspace: FinanceWorkspace, input: DebtInput): FinanceWorkspace {
  const clean = validateDebtInput(input)
  const at = nowIso()
  const debt: FinanceDebt = { ...clean, id: uid('debt'), created_at: at, updated_at: at }
  return commit(workspace, { debts: [...workspace.debts, debt] }, audit('create', 'debt', debt.id, `Menambah hutang ${debt.borrower} kepada ${debt.lender}`))
}

export function updateDebt(workspace: FinanceWorkspace, id: string, input: DebtInput): FinanceWorkspace {
  const current = workspace.debts.find((debt) => debt.id === id)
  if (!current) throw new FinanceValidationError('Hutang tidak ditemukan.')
  const next = { ...current, ...validateDebtInput(input), updated_at: nowIso() }
  return commit(workspace, { debts: workspace.debts.map((debt) => debt.id === id ? next : debt) }, audit('update', 'debt', id, `Memperbarui hutang ${next.borrower} kepada ${next.lender}`))
}

export function deleteDebt(workspace: FinanceWorkspace, id: string): FinanceWorkspace {
  const debt = workspace.debts.find((item) => item.id === id)
  if (!debt) throw new FinanceValidationError('Hutang tidak ditemukan.')
  return commit(workspace, { debts: workspace.debts.filter((item) => item.id !== id) }, audit('delete', 'debt', id, `Menghapus hutang ${debt.borrower} kepada ${debt.lender}`))
}

function audit(action: FinanceAuditEvent['action'], entity: FinanceAuditEvent['entity'], entity_id: string, summary: string): FinanceAuditEvent {
  return { id: uid('evt'), action, entity, entity_id, at: nowIso(), summary }
}

function commit(workspace: FinanceWorkspace, patch: Partial<Pick<FinanceWorkspace, 'projects' | 'transactions' | 'debts'>>, event: FinanceAuditEvent): FinanceWorkspace {
  const next = { ...workspace, ...patch, updated_at: event.at, audit: [...workspace.audit, event] }
  workspaceTotals(next)
  sumMoney(next.debts.map((debt) => debt.amount), 'hutang')
  sumMoney(next.debts.map((debt) => debt.repaid), 'pembayaran hutang')
  return next
}

export function seedFinanceWorkspace(): FinanceWorkspace {
  return seedDemoFinanceWorkspace()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object'
}

function validIsoDate(value: unknown) {
  return typeof value === 'string' && isRealIsoDate(value)
}

function validTimestamp(value: unknown) {
  return typeof value === 'string' && !Number.isNaN(new Date(value).getTime())
}

function validMoney(value: unknown, allowZero = true) {
  return typeof value === 'number' && Number.isSafeInteger(value) && (allowZero ? value >= 0 : value > 0)
}

export function isFinanceWorkspace(value: unknown): value is FinanceWorkspace {
  if (!isRecord(value) || value.version !== 3 || value.mode !== 'demo' || !Array.isArray(value.projects) || !Array.isArray(value.transactions) || !Array.isArray(value.debts) || !Array.isArray(value.audit) || !validTimestamp(value.updated_at)) return false
  const projectIds = new Set<string>()
  const projectMap = new Map<string, Record<string, unknown>>()
  const projectNames = new Set<string>()
  for (const project of value.projects) {
    if (!isRecord(project) || typeof project.id !== 'string' || projectIds.has(project.id) || typeof project.name !== 'string' || !project.name.trim() || !COMPANIES.includes(project.company as CompanyId) || project.wallet !== COMPANY_WALLET[project.company as CompanyId] || !PROJECT_STATUSES.includes(project.status as ProjectStatus) || !validIsoDate(project.started_on) || !(project.completed_on === null || validIsoDate(project.completed_on)) || typeof project.client !== 'string' || !(project.client_company === undefined || typeof project.client_company === 'string') || !(project.referral_name === undefined || typeof project.referral_name === 'string') || !(project.client_address === undefined || typeof project.client_address === 'string') || !(project.client_contact === undefined || typeof project.client_contact === 'string') || !(project.contract_value === null || validMoney(project.contract_value)) || typeof project.notes !== 'string' || !validTimestamp(project.created_at) || !validTimestamp(project.updated_at)) return false
    const projectNameKey = `${project.company}:${project.name.trim().toLocaleLowerCase('id-ID')}`
    if (projectNames.has(projectNameKey)) return false
    if (project.status === 'completed' && (!validIsoDate(project.completed_on) || String(project.completed_on) < String(project.started_on))) return false
    if (project.status !== 'completed' && project.completed_on !== null) return false
    projectIds.add(project.id)
    projectMap.set(project.id, project)
    projectNames.add(projectNameKey)
  }
  const transactionIds = new Set<string>()
  for (const row of value.transactions) {
    if (!isRecord(row) || typeof row.id !== 'string' || transactionIds.has(row.id) || !validIsoDate(row.date) || !['income', 'expense'].includes(String(row.direction)) || !validMoney(row.amount, false) || !(row.admin_fee === undefined || validMoney(row.admin_fee)) || !(row.purchased_by === undefined || typeof row.purchased_by === 'string') || !['project', 'office'].includes(String(row.scope)) || !WALLETS.includes(row.wallet as WalletId) || typeof row.notes !== 'string' || !validTimestamp(row.created_at) || !validTimestamp(row.updated_at)) return false
    const linkedProject = typeof row.project_id === 'string' ? projectMap.get(row.project_id) : undefined
    if (row.scope === 'project' && (!linkedProject || String(row.date) < String(linkedProject.started_on) || row.company !== linkedProject.company || row.wallet !== linkedProject.wallet || row.office_category !== null)) return false
    if (row.scope === 'office' && (row.direction !== 'expense' || row.company !== null || row.project_id !== null || !OFFICE_CATEGORIES.includes(row.office_category as OfficeCategory))) return false
    transactionIds.add(row.id)
  }
  const debtIds = new Set<string>()
  for (const debt of value.debts) {
    if (!isRecord(debt) || typeof debt.id !== 'string' || debtIds.has(debt.id) || !validIsoDate(debt.date) || !WALLETS.includes(debt.borrower as WalletId) || !WALLETS.includes(debt.lender as WalletId) || debt.borrower === debt.lender || !validMoney(debt.amount, false) || !validMoney(debt.repaid) || Number(debt.repaid) > Number(debt.amount) || typeof debt.notes !== 'string' || !validTimestamp(debt.created_at) || !validTimestamp(debt.updated_at)) return false
    debtIds.add(debt.id)
  }
  if (!value.audit.every((event) => isRecord(event) && typeof event.id === 'string' && ['create', 'update', 'delete', 'reset'].includes(String(event.action)) && ['project', 'transaction', 'debt', 'workspace'].includes(String(event.entity)) && typeof event.entity_id === 'string' && validTimestamp(event.at) && typeof event.summary === 'string')) return false
  try {
    workspaceTotals(value as unknown as FinanceWorkspace)
    sumMoney((value.debts as FinanceDebt[]).map((debt) => debt.amount), 'hutang')
    sumMoney((value.debts as FinanceDebt[]).map((debt) => debt.repaid), 'pembayaran hutang')
    return true
  } catch {
    return false
  }
}

export function projectYear(project: FinanceProject) {
  return Number(project.started_on.slice(0, 4))
}

export function investorRate(company: CompanyId) {
  return company === 'Holla' || company === 'Texturin Surabaya' ? 0.05 : 0
}

/** Bagian investor dihitung dari pemasukan bruto, bukan dari laba setelah biaya. */
export function investorShareFromIncome(income: number, rate: number) {
  return Math.floor(Math.max(0, income) * rate)
}

export function projectProfitAndLoss(project: FinanceProject, transactions: FinanceTransaction[], includeUnfinished = false) {
  const totals = projectTotals(project, transactions)
  const finalized = visibleProjectStatus(project.status) === 'completed'
  const available = finalized || includeUnfinished
  const rate = available ? investorRate(project.company) : 0
  const investorShare = available ? investorShareFromIncome(totals.income, rate) : 0
  return { ...totals, finalized, investorRate: rate, investorShare, netAfterInvestor: available ? totals.net - investorShare : null }
}

export function transactionTotal(transaction: Pick<FinanceTransaction, 'amount' | 'admin_fee'>) {
  const amount = transaction.amount
  const adminFee = transaction.admin_fee ?? 0
  if (!Number.isSafeInteger(amount) || !Number.isSafeInteger(adminFee) || adminFee < 0) throw new FinanceValidationError('Nominal transaksi tidak aman.')
  return sumMoney([amount, adminFee], 'total transaksi')
}

export function transactionCash(transaction: Pick<FinanceTransaction, 'amount' | 'admin_fee' | 'direction'>) {
  const total = transactionTotal(transaction)
  return transaction.direction === 'income'
    ? { income: transaction.amount, expense: transaction.admin_fee ?? 0 }
    : { income: 0, expense: total }
}

export function projectTotals(project: FinanceProject, transactions: FinanceTransaction[]) {
  const rows = transactions.filter((transaction) => transaction.project_id === project.id)
  const incomeRows = rows.filter((row) => row.direction === 'income')
  const income = sumMoney(incomeRows.map((row) => { transactionTotal(row); return row.amount }), 'pemasukan Project')
  const expense = sumMoney([...rows.filter((row) => row.direction === 'expense').map(transactionTotal), ...incomeRows.map((row) => row.admin_fee ?? 0)], 'pengeluaran Project')
  return { income, expense, net: income - expense, transactions: rows.length }
}

export function workspaceTotals(workspace: FinanceWorkspace) {
  const income = sumMoney(workspace.transactions.map((row) => transactionCash(row).income), 'pemasukan')
  const expense = sumMoney(workspace.transactions.map((row) => transactionCash(row).expense), 'pengeluaran')
  const office = sumMoney(workspace.transactions.filter((row) => row.scope === 'office').map(transactionTotal), 'Operasional Kantor')
  return { income, expense, net: income - expense, office }
}
