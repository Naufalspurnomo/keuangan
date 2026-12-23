import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import DeleteConfirmationDialog from './DeleteConfirmationDialog'

afterEach(cleanup)

describe('delete confirmation', () => {
  it('keeps deletion unavailable when the existing Project rule blocks it', () => {
    const onConfirm = vi.fn()
    render(<DeleteConfirmationDialog confirmation={{ title: 'Hapus Project?', description: 'Project masih memiliki transaksi.', disabled: true, confirmLabel: 'Hapus Project', onConfirm }} onClose={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Hapus Project' })).toBeDisabled()
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('does not delete when cancelled and shows the selected record', () => {
    const onConfirm = vi.fn()
    const onClose = vi.fn()
    render(<DeleteConfirmationDialog confirmation={{ title: 'Hapus transaksi?', description: 'Periksa transaksi.', details: [{ label: 'Keterangan', value: 'Biaya bahan' }, { label: 'Jumlah', value: 'Rp 500.000' }], confirmLabel: 'Hapus transaksi', onConfirm }} onClose={onClose} />)
    const dialog = screen.getByRole('alertdialog', { name: 'Hapus transaksi?' })
    expect(within(dialog).getByText('Biaya bahan')).toBeInTheDocument()
    expect(within(dialog).getByText('Rp 500.000')).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Batal' }))
    expect(onClose).toHaveBeenCalledOnce()
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('requires the exact confirmation word and blocks repeated submission', async () => {
    let finish!: () => void
    const onConfirm = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
    const onClose = vi.fn()
    render(<DeleteConfirmationDialog confirmation={{ title: 'Hapus Project selamanya?', description: 'Data akan dihapus.', confirmationWord: 'hapus', confirmLabel: 'Hapus permanen', onConfirm }} onClose={onClose} />)
    const dialog = screen.getByRole('alertdialog')
    const button = within(dialog).getByRole('button', { name: 'Hapus permanen' })
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Hapus' } })
    expect(button).toBeDisabled()
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'hapus' } })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(onConfirm).toHaveBeenCalledOnce()
    expect(within(dialog).getByRole('button', { name: 'Menghapus…' })).toBeDisabled()
    finish()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  })
})
