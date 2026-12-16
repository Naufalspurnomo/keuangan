import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import CanonicalTransactionMutationDialog from './CanonicalTransactionMutationDialog'
import { seedFinanceWorkspace } from './financeWorkspace'

describe('canonical transaction corrections', () => {
  it('allows correcting the buyer on a material expense', async () => {
    const row = { ...seedFinanceWorkspace().transactions[0], scope: 'project' as const, direction: 'expense' as const, category: 'Bahan', purchased_by: 'Naufal' }
    const onSubmit = vi.fn(async () => {})
    render(<CanonicalTransactionMutationDialog row={row} action="correction" saving={false} onSubmit={onSubmit} onClose={() => {}} />)
    fireEvent.change(screen.getByLabelText('Dibeli oleh'), { target: { value: 'Adit' } })
    fireEvent.change(screen.getByLabelText('Alasan koreksi *'), { target: { value: 'Perbaiki nama pembeli' } })
    fireEvent.click(screen.getByRole('button', { name: 'Simpan koreksi' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith({ reason: 'Perbaiki nama pembeli', purchasedBy: 'Adit' }))
  })

  it('allows selecting a numbered Tendon for a project income', async () => {
    const row = { ...seedFinanceWorkspace().transactions[0], scope: 'project' as const, direction: 'income' as const, category: 'DP' }
    const onSubmit = vi.fn(async () => {})
    render(<CanonicalTransactionMutationDialog row={row} action="correction" saving={false} onSubmit={onSubmit} onClose={() => {}} />)
    fireEvent.change(screen.getByLabelText('Kategori *'), { target: { value: 'Tendon' } })
    fireEvent.change(screen.getByLabelText('Tendon ke- *'), { target: { value: '3' } })
    fireEvent.change(screen.getByLabelText('Alasan koreksi *'), { target: { value: 'Perbaiki termin' } })
    fireEvent.click(screen.getByRole('button', { name: 'Simpan koreksi' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith({ reason: 'Perbaiki termin', category: 'Tendon 3' }))
  })
})
