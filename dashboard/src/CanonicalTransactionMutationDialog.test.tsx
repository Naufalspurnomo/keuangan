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

  it('replaces and removes the active evidence from transaction correction', async () => {
    const source = seedFinanceWorkspace().transactions.find((item) => item.scope === 'project')!
    const row = { ...source, scope: 'project' as const, project_id: source.project_id! }
    const evidence = {
      id: '44444444-4444-4444-8444-444444444444', project_id: row.project_id,
      ledger_source_key: row.id, mime_type: 'image/png' as const, byte_size: 12,
      sha256: 'a'.repeat(64), original_name: 'lama.png', review_status: 'pending' as const,
      review_note: null, reviewed_at: null, created_at: '2026-11-10T00:00:00Z', lock_version: 0,
    }
    const replacement = { ...evidence, id: '55555555-5555-4555-8555-555555555555', original_name: 'baru.png' }
    const api = {
      list: vi.fn(async () => [evidence]),
      download: vi.fn(), upload: vi.fn(), review: vi.fn(),
      replace: vi.fn(async () => replacement), remove: vi.fn(async () => undefined),
    }
    const session = {
      csrfToken: 'csrf-token-that-is-long-enough',
      capabilities: { projectWrites: true, documentWrites: true, transactionCorrections: true, transactionReversals: true },
    }
    const onSubmit = vi.fn(async () => {})
    const onClose = vi.fn()
    render(<CanonicalTransactionMutationDialog row={row} action="correction" saving={false} onSubmit={onSubmit} onClose={onClose} evidenceApi={api} evidenceSession={session} />)

    expect(await screen.findByRole('button', { name: 'Buka bukti' })).toBeTruthy()
    expect(screen.getByLabelText('Ganti bukti transaksi')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Alasan koreksi *'), { target: { value: 'Foto baru lebih jelas' } })
    const file = new File([new Uint8Array([137, 80, 78, 71])], 'baru.png', { type: 'image/png' })
    fireEvent.change(screen.getByLabelText('Ganti bukti transaksi'), { target: { files: [file] } })
    await waitFor(() => expect(api.replace).toHaveBeenCalledWith(evidence, file, 'Foto baru lebih jelas', session))
    expect(screen.getByText('Bukti diganti. Arsip bukti sebelumnya tetap tersimpan.')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Hapus bukti' }))
    expect(screen.getByText('Hapus bukti aktif dari transaksi?')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: 'Hapus bukti' }).at(-1)!)
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith(replacement, 'Foto baru lebih jelas', session))
    expect(screen.getByText('Bukti dihapus dari tampilan transaksi. Arsip audit tetap tersimpan.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Tutup koreksi' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onSubmit).not.toHaveBeenCalled()
  })
})
