import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { TransactionRows } from './FinancePages'
import { seedFinanceWorkspace } from './financeWorkspace'
import { IDR } from './financeView'

afterEach(cleanup)

describe('TransactionRows', () => {
  it('separates income and expense amounts into their matching columns', () => {
    const workspace = seedFinanceWorkspace()
    const income = workspace.transactions.find((row) => row.direction === 'income')!
    const expense = workspace.transactions.find((row) => row.direction === 'expense')!

    render(<TransactionRows rows={[income, expense]} projects={workspace.projects} />)

    expect(screen.getByRole('columnheader', { name: 'Pemasukan' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'Pengeluaran' })).toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: 'Jenis' })).toBeNull()
    expect(screen.queryByRole('columnheader', { name: 'Jumlah' })).toBeNull()

    const incomeRow = screen.getByText(income.notes).closest('tr')!
    const expenseRow = screen.getByText(expense.notes).closest('tr')!
    const cellText = (row: HTMLTableRowElement, label: string) => row.querySelector(`[data-label="${label}"]`)?.textContent?.replace(/\s+/g, '').trim()
    expect(cellText(incomeRow, 'Pemasukan')).toBe(IDR.format(income.amount).replace(/\s+/g, ''))
    expect(cellText(incomeRow, 'Pengeluaran')).toBe('—')
    expect(cellText(expenseRow, 'Pemasukan')).toBe('—')
    expect(cellText(expenseRow, 'Pengeluaran')).toBe(IDR.format(expense.amount).replace(/\s+/g, ''))
  })
})
