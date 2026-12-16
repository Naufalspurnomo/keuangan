import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { seedFinanceWorkspace, workspaceTotals } from './financeWorkspace'
import { cashMonths, groupMovement } from './dashboardCash'
import CashDesk from './CashDesk'

function fixture() {
  const seed = seedFinanceWorkspace()
  const projects = ['a', 'b'].map(id => ({ ...seed.projects[0], id, name: 'Studio' }))
  const base = { ...seed.transactions[0], scope: 'project' as const, date: '2026-01-02', amount: 100, admin_fee: 5 }
  const transactions = [
    { ...base, id: 'in', direction: 'income' as const, project_id: 'a' },
    { ...base, id: 'out', direction: 'expense' as const, project_id: 'b' },
  ]
  return { ...seed, transactions, projects }
}

describe('dashboard cash analysis', () => {
  it('reconciles fees, empty months and the year boundary with the ledger', () => {
    const workspace = fixture()
    const months = cashMonths(workspace.transactions, '2026-01-02')
    expect(months).toHaveLength(12)
    expect(months[10]).toMatchObject({ key: '2025-12', net: 0 })
    const { net, income, expense } = workspaceTotals(workspace)
    expect(months[11]).toMatchObject({ key: '2026-01', net, income, expense })
    expect(groupMovement(months[11].rows, row => row.project_id!).map(group => group.net)).toEqual([95, -105])
  })

  it('opens the selected project by identity and clears details when changing month', () => {
    const open = vi.fn()
    render(<CashDesk workspace={fixture()} through="2026-01-02" onOffice={vi.fn()} onProject={open} />)
    const rows = screen.getAllByRole('button', { name: /Studio/ })
    expect(rows).toHaveLength(2)
    fireEvent.click(rows[0])
    fireEvent.click(screen.getByRole('button', { name: 'Buka project' }))
    expect(open).toHaveBeenCalledWith('b')
    fireEvent.click(screen.getByRole('button', { name: 'Bulan sebelumnya' }))
    expect(screen.queryByRole('button', { name: 'Buka project' })).toBeNull()
    expect(screen.getByText('Belum ada transaksi bulan ini.')).toBeTruthy()
  })
})
