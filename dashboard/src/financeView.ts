import {
  COMPANIES,
  WALLETS,
  projectTotals,
  sumMoney,
  transactionCash,
  workspaceTotals,
  type CompanyId,
  type FinanceProject,
  type FinanceTransaction,
  type FinanceWorkspace,
  type ProjectStatus,
  type TransactionDirection,
  type TransactionScope,
  type WalletId,
} from './financeWorkspace'
import type { CashTrendPoint, ProjectSummary, WalletSnapshot } from './snapshot'
import type { Transaction } from './types'
import { visibleProjectStatus } from './projectStatus'

export const IDR = new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 })
export const DATE = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })

export function dateLabel(value: string | null | undefined) {
  if (!value?.trim()) return 'Belum dipilih'
  const date = new Date(`${value.slice(0, 10)}T00:00`)
  return Number.isNaN(date.getTime()) ? 'Tanggal tidak valid' : DATE.format(date)
}

export function projectLabel(project: FinanceProject | undefined) {
  return project?.name ?? 'Project tidak ditemukan'
}

export function projectStatusLabel(status: ProjectStatus) {
  const visibleStatus = visibleProjectStatus(status)
  return visibleStatus === 'completed' ? 'Selesai' : visibleStatus === 'cancelled' ? 'Dibatalkan' : 'Aktif'
}

export function directionLabel(direction: TransactionDirection) {
  return direction === 'income' ? 'Pemasukan' : 'Pengeluaran'
}

export function scopeLabel(scope: TransactionScope) {
  return scope === 'project' ? 'Project' : 'Operasional Kantor'
}

export function walletBalances(workspace: FinanceWorkspace) {
  const wallets = workspace.live_wallets?.map((wallet) => wallet.name) ?? WALLETS
  return wallets.map((wallet) => {
    const rows = workspace.transactions.filter((row) => row.wallet === wallet)
    const income = sumMoney(rows.map((row) => transactionCash(row).income), `pemasukan ${wallet}`)
    const expense = sumMoney(rows.map((row) => transactionCash(row).expense), `pengeluaran ${wallet}`)
    const lent = sumMoney(workspace.debts.filter((debt) => debt.lender === wallet).map((debt) => debt.amount - debt.repaid), `piutang ${wallet}`)
    const borrowed = sumMoney(workspace.debts.filter((debt) => debt.borrower === wallet).map((debt) => debt.amount - debt.repaid), `hutang ${wallet}`)
    const balance = workspace.live_wallets?.find((item) => item.name === wallet)?.balance ?? income - expense
    const adjusted = sumMoney([balance, lent, -borrowed], `saldo penyesuaian ${wallet}`)
    return { wallet, income, expense, balance, lent, borrowed, adjusted }
  })
}

export function consolidatedCash(workspace: FinanceWorkspace) {
  if (typeof workspace.live_cash_balance === 'number') return sumMoney([workspace.live_cash_balance], 'kas konsolidasi')
  if (workspace.live_wallets) return sumMoney(workspace.live_wallets.map((wallet) => wallet.balance), 'kas konsolidasi')
  return workspaceTotals(workspace).net
}

export function projectView(project: FinanceProject, workspace: FinanceWorkspace) {
  const totals = projectTotals(project, workspace.transactions)
  return { ...project, ...totals }
}

export interface ReportFilters {
  dateFrom: string
  dateTo: string
  wallet: 'all' | WalletId
  company: 'all' | CompanyId
  projectId: 'all' | string
  scope: 'all' | TransactionScope
  direction: 'all' | TransactionDirection
  projectStatus: 'all' | ProjectStatus
}

export const defaultReportFilters = (workspace: FinanceWorkspace): ReportFilters => {
  const dates = workspace.transactions.map((row) => row.date).sort()
  return {
    dateFrom: dates[0] ?? '',
    dateTo: dates.at(-1) ?? '',
    wallet: 'all', company: 'all', projectId: 'all', scope: 'all', direction: 'all', projectStatus: 'all',
  }
}

export interface ReportRow {
  id: string
  date: string
  direction: TransactionDirection
  amount: number
  admin_fee?: number
  scope: TransactionScope
  wallet: WalletId
  company: CompanyId | null
  project: string | null
  status: ProjectStatus | null
  category: string | null
  notes: string
}

export interface ReportModel {
  mode: FinanceWorkspace['mode']
  generatedAt: string
  filters: ReportFilters
  rows: ReportRow[]
  totals: { income: number; expense: number; net: number; projectExpense: number; officeExpense: number }
  scopeText: string[]
}

export function buildReportModel(workspace: FinanceWorkspace, filters: ReportFilters, generatedAt = new Date().toISOString()): ReportModel {
  const projects = new Map(workspace.projects.map((project) => [project.id, project]))
  const rows = workspace.transactions.filter((row) => {
    const project = row.project_id ? projects.get(row.project_id) : undefined
    if (filters.dateFrom && row.date < filters.dateFrom) return false
    if (filters.dateTo && row.date > filters.dateTo) return false
    if (filters.wallet !== 'all' && row.wallet !== filters.wallet) return false
    if (filters.company !== 'all' && row.company !== filters.company) return false
    if (filters.projectId !== 'all' && row.project_id !== filters.projectId) return false
    if (filters.scope !== 'all' && row.scope !== filters.scope) return false
    if (filters.direction !== 'all' && row.direction !== filters.direction) return false
    if (filters.projectStatus !== 'all' && project?.status !== filters.projectStatus) return false
    return true
  }).sort((left, right) => right.date.localeCompare(left.date) || left.id.localeCompare(right.id))
    .map((row): ReportRow => {
      const project = row.project_id ? projects.get(row.project_id) : undefined
      return {
        id: row.id, date: row.date, direction: row.direction, amount: row.amount, admin_fee: row.admin_fee ?? 0, scope: row.scope,
        wallet: row.wallet, company: row.company, project: project?.name ?? null, status: project?.status ?? null,
        category: row.office_category, notes: row.notes,
      }
    })
  const income = sumMoney(rows.map((row) => transactionCash(row).income), 'pemasukan laporan')
  const expense = sumMoney(rows.map((row) => transactionCash(row).expense), 'pengeluaran laporan')
  const projectExpense = sumMoney(rows.filter((row) => row.scope === 'project').map((row) => transactionCash(row).expense), 'biaya Project laporan')
  const officeExpense = sumMoney(rows.filter((row) => row.scope === 'office').map((row) => transactionCash(row).expense), 'biaya kantor laporan')
  const scopeText = [
    filters.dateFrom || filters.dateTo ? `${filters.dateFrom ? dateLabel(filters.dateFrom) : 'Awal'} – ${filters.dateTo ? dateLabel(filters.dateTo) : 'Sekarang'}` : 'Semua tanggal',
    filters.wallet === 'all' ? 'Semua dompet' : filters.wallet,
    filters.company === 'all' ? 'Semua perusahaan' : filters.company,
    filters.scope === 'all' ? 'Semua aktivitas' : scopeLabel(filters.scope),
    filters.projectId === 'all' ? 'Semua Project' : `Project: ${workspace.projects.find((project) => project.id === filters.projectId)?.name ?? 'Tidak ditemukan'}`,
    filters.direction === 'all' ? 'Pemasukan & pengeluaran' : directionLabel(filters.direction),
    filters.projectStatus === 'all' ? 'Semua status Project' : `Status: ${projectStatusLabel(filters.projectStatus)}`,
  ]
  return { mode: workspace.mode, generatedAt, filters, rows, totals: { income, expense, net: income - expense, projectExpense, officeExpense }, scopeText }
}

export function availableReportOptions(workspace: FinanceWorkspace) {
  return { wallets: WALLETS, companies: COMPANIES, projects: [...workspace.projects].sort((a, b) => a.name.localeCompare(b.name, 'id-ID')) }
}

export function monthlyCashflow(rows: FinanceTransaction[], year: number) {
  return Array.from({ length: 12 }, (_, month) => {
    const prefix = `${year}-${String(month + 1).padStart(2, '0')}`
    const monthRows = rows.filter((row) => row.date.startsWith(prefix))
    const income = sumMoney(monthRows.map((row) => transactionCash(row).income), 'pemasukan bulanan')
    const expense = sumMoney(monthRows.map((row) => transactionCash(row).expense), 'pengeluaran bulanan')
    return { month, income, expense, net: income - expense }
  })
}

export function chartTransactions(workspace: FinanceWorkspace, includeInternal = false): Transaction[] {
  const projects = new Map(workspace.projects.map((project) => [project.id, project]))
  const external = workspace.transactions.map((row, index): Transaction => {
    const project = row.project_id ? projects.get(row.project_id) : undefined
    return {
      id: index + 1,
      source_key: row.id,
      transaction_date: row.date,
      transaction_type: directionLabel(row.direction),
      amount: row.amount,
      admin_fee: row.admin_fee ?? 0,
      wallet: row.wallet,
      company: row.company ?? 'Operasional Kantor',
      project: project?.name ?? 'Operasional Kantor',
      project_id: row.project_id,
      notes: row.notes,
      transfer_scope: 'external',
    }
  })
  if (!includeInternal) return external
  const internal = workspace.debts.flatMap((debt, index): Transaction[] => {
    const outstanding = debt.amount - debt.repaid
    if (outstanding <= 0) return []
    const base = external.length + index * 2
    return [{
      id: base + 1,
      source_key: `${debt.id}:lender`,
      transaction_date: debt.date,
      transaction_type: 'Pengeluaran',
      amount: outstanding,
      wallet: debt.lender,
      company: 'Hutang internal',
      project: 'Hutang internal',
      notes: `${debt.notes} · dipinjamkan ke ${debt.borrower}`,
      internal_movement: true,
      transfer_scope: 'internal',
    }, {
      id: base + 2,
      source_key: `${debt.id}:borrower`,
      transaction_date: debt.date,
      transaction_type: 'Pemasukan',
      amount: outstanding,
      wallet: debt.borrower,
      company: 'Hutang internal',
      project: 'Hutang internal',
      notes: `${debt.notes} · diterima dari ${debt.lender}`,
      internal_movement: true,
      transfer_scope: 'internal',
    }]
  })
  return [...external, ...internal]
}

export function chartWallets(workspace: FinanceWorkspace): WalletSnapshot[] {
  return walletBalances(workspace).map((row) => ({
    source_key: workspace.live_wallets?.find((item) => item.name === row.wallet)?.source_key ?? `demo-wallet:${row.wallet}`,
    name: row.wallet,
    balance: row.balance,
  }))
}

export function chartProjects(workspace: FinanceWorkspace): ProjectSummary[] {
  return workspace.projects.map((project) => {
    const totals = projectTotals(project, workspace.transactions)
    const dates = workspace.transactions.filter((row) => row.project_id === project.id).map((row) => row.date).sort()
    return {
      name: project.name,
      portfolio: project.company.startsWith('Texturin') ? 'Texturin' : 'Hollawall',
      net_cashflow: totals.net,
      transaction_count: totals.transactions,
      first_activity_on: dates[0],
      last_activity_on: dates.at(-1),
      started_on: project.started_on,
      completed_on: project.completed_on,
      lifecycle_status: visibleProjectStatus(project.status),
      source_key_first: project.id,
      source_key_latest: project.id,
    }
  })
}

export function cashTrend(workspace: FinanceWorkspace, months = 12): CashTrendPoint[] {
  if (workspace.live_cash_trend) return workspace.live_cash_trend
  const ordered = [...workspace.transactions].sort((left, right) => left.date.localeCompare(right.date))
  const latest = ordered.at(-1)?.date ?? new Date().toISOString().slice(0, 10)
  const latestDate = new Date(`${latest.slice(0, 7)}-01T00:00:00Z`)
  const firstDate = new Date(Date.UTC(latestDate.getUTCFullYear(), latestDate.getUTCMonth() - (months - 1), 1))
  const firstKey = `${firstDate.getUTCFullYear()}-${String(firstDate.getUTCMonth() + 1).padStart(2, '0')}`
  let balance = sumMoney(ordered.filter((row) => row.date.slice(0, 7) < firstKey).map((row) => { const cash = transactionCash(row); return cash.income - cash.expense }), 'saldo awal tren')
  return Array.from({ length: months }, (_, index) => {
    const date = new Date(Date.UTC(firstDate.getUTCFullYear(), firstDate.getUTCMonth() + index, 1))
    const month = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`
    const rows = ordered.filter((row) => row.date.startsWith(month))
    const netMovement = sumMoney(rows.map((row) => { const cash = transactionCash(row); return cash.income - cash.expense }), `pergerakan ${month}`)
    balance = sumMoney([balance, netMovement], `saldo ${month}`)
    return { month, balance, net_movement: netMovement }
  })
}

export function workspaceDataThrough(workspace: FinanceWorkspace) {
  return workspace.transactions.reduce((latest, row) => row.date > latest ? row.date : latest, '') || null
}
