import { describe, expect, it } from 'vitest'

import { buildReportModel, cashTrend, chartProjects, chartTransactions, chartWallets, consolidatedCash, dateLabel, defaultReportFilters, walletBalances } from './financeView'
import { seedFinanceWorkspace, workspaceTotals } from './financeWorkspace'
import { buildCanonicalReportDataset } from './canonicalReports'

describe('finance report model', () => {
  it('reconciles income fees as expenses across dashboard, wallets, trends and reports', () => {
    const seeded = seedFinanceWorkspace()
    const row = seeded.transactions.find((item) => item.direction === 'income' && item.project_id)!
    const workspace = { ...seeded, transactions: [{ ...row, amount: 10_000_000, admin_fee: 1_000_000 }], debts: [] }
    const model = buildReportModel(workspace, defaultReportFilters(workspace))
    expect(workspaceTotals(workspace)).toMatchObject({ income: 10_000_000, expense: 1_000_000, net: 9_000_000 })
    expect(walletBalances(workspace).find((item) => item.wallet === row.wallet)).toMatchObject({ income: 10_000_000, expense: 1_000_000, balance: 9_000_000 })
    expect(model.totals).toMatchObject({ income: 10_000_000, expense: 1_000_000, net: 9_000_000 })
    expect(cashTrend(workspace).at(-1)?.balance).toBe(9_000_000)
    expect(chartTransactions(workspace)[0].admin_fee).toBe(1_000_000)
    expect(buildCanonicalReportDataset(workspace, model, 'cashflow').totals.map((item) => item[1])).toEqual(expect.arrayContaining(['Rp\u00a010.000.000', 'Rp\u00a01.000.000', 'Rp\u00a09.000.000']))
  })
  it('uses the canonical snapshot cash balance when opening or adjustments make it differ from transaction net', () => {
    const workspace = { ...seedFinanceWorkspace(), live_wallets: [{ source_key: 'w1', name: 'CV HB(101)', balance: 1_250_000 }], live_cash_balance: 1_250_000 }
    expect(workspaceTotals(workspace).net).not.toBe(1_250_000)
    expect(consolidatedCash(workspace)).toBe(1_250_000)
  })

  it('falls back to live wallet balances and then transaction net without a canonical cash metric', () => {
    const seeded = seedFinanceWorkspace()
    const withWallets = { ...seeded, live_wallets: [{ source_key: 'w1', name: 'CV HB(101)', balance: 2_000_000 }, { source_key: 'w2', name: 'TX Bali', balance: -500_000 }] }
    expect(consolidatedCash(withWallets)).toBe(1_500_000)
    expect(consolidatedCash(seeded)).toBe(workspaceTotals(seeded).net)
  })

  it('renders empty or missing optional report dates without crashing', () => {
    expect(dateLabel('')).toBe('Belum dipilih')
    expect(dateLabel(null)).toBe('Belum dipilih')
    expect(dateLabel(undefined)).toBe('Belum dipilih')
    expect(dateLabel('2026-11-11')).not.toBe('Tanggal tidak valid')
    expect(dateLabel('not-a-date')).toBe('Tanggal tidak valid')
  })

  it('uses one filtered model for preview and PDF with complete scope metadata', () => {
    const workspace = seedFinanceWorkspace()
    const filters = { ...defaultReportFilters(workspace), scope: 'office' as const, wallet: 'TX Bali' as const, direction: 'expense' as const }
    const model = buildReportModel(workspace, filters, '2026-10-27T10:00:00.000Z')
    expect(model.rows).toHaveLength(1)
    expect(model.rows[0]).toMatchObject({ scope: 'office', wallet: 'TX Bali', direction: 'expense' })
    expect(model.totals.expense).toBe(model.rows[0].amount)
    expect(model.totals.officeExpense).toBe(model.rows[0].amount)
    expect(model.scopeText).toHaveLength(7)
    expect(model.scopeText).toContain('TX Bali')
    expect(model.scopeText).toContain('Operasional Kantor')
    expect(model.scopeText).toContain('Pengeluaran')
  })

  it('keeps report totals reconciled for all transactions', () => {
    const workspace = seedFinanceWorkspace()
    const model = buildReportModel(workspace, defaultReportFilters(workspace), '2026-10-27T10:00:00.000Z')
    expect(model.totals.net).toBe(model.totals.income - model.totals.expense)
    expect(model.totals.expense).toBe(model.totals.projectExpense + model.totals.officeExpense)
    expect(model.rows).toHaveLength(workspace.transactions.length)
  })

  it('derives every showcase chart from the same finance workspace', () => {
    const workspace = seedFinanceWorkspace()
    const transactions = chartTransactions(workspace)
    const wallets = chartWallets(workspace)
    const projects = chartProjects(workspace)
    const trend = cashTrend(workspace)

    expect(transactions).toHaveLength(workspace.transactions.length)
    const traceable = chartTransactions(workspace, true)
    expect(traceable).toHaveLength(workspace.transactions.length + 2)
    expect(traceable.filter((row) => row.transfer_scope === 'internal')).toHaveLength(2)
    expect(traceable.filter((row) => row.transfer_scope === 'internal').reduce((sum, row) => sum + (row.transaction_type === 'Pemasukan' ? row.amount : -row.amount), 0)).toBe(0)
    expect(projects).toHaveLength(workspace.projects.length)
    expect(wallets).toEqual(walletBalances(workspace).map((row) => ({
      source_key: `demo-wallet:${row.wallet}`,
      name: row.wallet,
      balance: row.balance,
    })))
    expect(trend).toHaveLength(12)
    expect(trend.at(-1)?.balance).toBe(workspaceTotals(workspace).net)
  })
})
