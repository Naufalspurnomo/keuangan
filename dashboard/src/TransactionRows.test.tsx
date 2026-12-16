import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { TransactionRows } from './FinancePages'
import { seedFinanceWorkspace } from './financeWorkspace'
import { IDR } from './financeView'

describe('transaction table', () => {
  it('shows the stored category and keeps row actions available in a Project', () => {
    const workspace = seedFinanceWorkspace()
    const source = workspace.transactions.find((row) => row.scope === 'project')!
    const edit = vi.fn()
    render(<TransactionRows projectContext rows={[{ ...source, category: 'Bahan Alat' }, { ...source, id: 'missing', category: null }]} projects={workspace.projects} onEdit={edit} />)

    expect(screen.getByRole('columnheader', { name: 'Kategori' })).toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: 'Aktivitas' })).toBeNull()
    const rows = screen.getAllByRole('row')
    expect(within(rows[1]).getByText('Bahan Alat').parentElement).toHaveAttribute('data-tone')
    expect(within(rows[2]).getByText('Tidak tercatat')).toBeInTheDocument()
    fireEvent.click(within(rows[1]).getByRole('button', { name: /Ubah transaksi/ }))
    expect(edit).toHaveBeenCalledWith(expect.objectContaining({ id: source.id }))
  })

  it('uses the recorded office category when no canonical category is present', () => {
    const workspace = seedFinanceWorkspace()
    const office = workspace.transactions.find((row) => row.scope === 'office')!
    render(<TransactionRows rows={[{ ...office, category: null }]} projects={workspace.projects} />)
    expect(screen.getByRole('columnheader', { name: 'Aktivitas' })).toBeInTheDocument()
    expect(within(screen.getAllByRole('row')[1]).getByText(office.office_category!)).toBeInTheDocument()
  })

  it('splits income and expense amounts into their matching columns with accessible names', () => {
    const workspace = seedFinanceWorkspace()
    const source = workspace.transactions.find((row) => row.scope === 'project')!
    render(<TransactionRows projectContext rows={[{ ...source, id: 'in', direction: 'income' }, { ...source, id: 'out', direction: 'expense' }]} projects={workspace.projects} />)
    const rows = screen.getAllByRole('row').slice(1)
    const idr = IDR.format(source.amount).replace(/\s+/g, ' ')
    expect(within(rows[0]).getByText(idr)).toBeInTheDocument()
    expect(within(rows[0]).getByText('—')).toBeInTheDocument()
    expect(within(rows[1]).getByText('—')).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'Pemasukan' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'Pengeluaran' })).toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: 'Jenis' })).toBeNull()
    expect(screen.queryByRole('columnheader', { name: 'Jumlah' })).toBeNull()
  })
})
