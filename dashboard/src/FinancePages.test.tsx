import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DebtWorkspace, OfficeWorkspace } from './FinancePages'
import { seedFinanceWorkspace } from './financeWorkspace'

afterEach(cleanup)

describe('empty finance workspaces', () => {
  const workspace = { ...seedFinanceWorkspace(), transactions: [], debts: [] }

  it('offers the office action only when creation is allowed', () => {
    const onAdd = vi.fn()
    const props = { workspace, onAdd, onEdit: vi.fn(), onDelete: vi.fn() }
    const { rerender } = render(<OfficeWorkspace {...props} readOnly />)
    expect(screen.getByText('Belum ada biaya kantor tercatat.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Catat biaya' })).toBeNull()
    rerender(<OfficeWorkspace {...props} readOnly canCreateTransactions />)
    fireEvent.click(screen.getByRole('button', { name: 'Catat biaya' }))
    expect(onAdd).toHaveBeenCalledTimes(1)
    rerender(<OfficeWorkspace {...props} />)
    expect(screen.getAllByRole('button', { name: 'Catat biaya' })).toHaveLength(1)
  })

  it('offers the debt action only when creation is allowed', () => {
    const onAdd = vi.fn()
    const { rerender } = render(<DebtWorkspace workspace={workspace} onAdd={onAdd} canCreate={false} />)
    expect(screen.getByText('Belum ada hutang tercatat.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Tambah hutang' })).toBeNull()
    rerender(<DebtWorkspace workspace={workspace} onAdd={onAdd} />)
    fireEvent.click(screen.getByRole('button', { name: 'Tambah hutang' }))
    expect(onAdd).toHaveBeenCalledTimes(1)
    expect(screen.getAllByRole('button', { name: 'Tambah hutang' })).toHaveLength(1)
  })

  it('retains the table and relies on the topbar action when records exist', () => {
    const populated = seedFinanceWorkspace()
    const { rerender } = render(<OfficeWorkspace workspace={populated} onAdd={vi.fn()} onEdit={vi.fn()} onDelete={vi.fn()} />)
    expect(screen.getByRole('table')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Catat biaya' })).toBeNull()
    rerender(<DebtWorkspace workspace={populated} onAdd={vi.fn()} />)
    expect(screen.getByRole('table')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Tambah hutang' })).toHaveLength(1)
  })
})
