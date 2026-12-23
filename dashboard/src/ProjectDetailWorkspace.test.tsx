import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import ProjectDetailWorkspace from './ProjectDetailWorkspace'
import { createEmptyProjectDraft, type ProjectRecord } from './projectDocuments'

const project: ProjectRecord = {
  ...createEmptyProjectDraft('2026-11-03'),
  id: '018f9ca2-355a-7d66-b1d5-4d4be6e2f321',
  name: 'Lobby Marvell',
  client_name: 'PT Marvell',
  issuer_key: 'cv-holla-berkreasi',
  wallet: 'CV HB(101)',
  company: 'HOLLA',
  status: 'active',
  lock_version: 2,
  archived_at: null,
  created_at: '2026-11-03T10:00:00Z',
  updated_at: '2026-11-03T10:00:00Z',
}

afterEach(cleanup)

describe('ProjectDetailWorkspace', () => {
  it('renders URL-controlled Transaksi, Presensi, and Quotation & Invoice tabs', () => {
    const onRouteChange = vi.fn()
    const onAddTransaction = vi.fn()
    render(<ProjectDetailWorkspace project={project} tab="transactions" onRouteChange={onRouteChange} onBack={vi.fn()} transactions={<p>Ledger Project</p>} presensi={<p>Bukti presensi</p>} documents={<p>Pusat dokumen</p>} onAddTransaction={onAddTransaction} />)
    expect(screen.getByText('Ledger Project')).toBeTruthy()
    expect(screen.queryByText(project.id!)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Tambah transaksi' }))
    expect(onAddTransaction).toHaveBeenCalledWith(project)
    fireEvent.click(screen.getByRole('tab', { name: 'Quotation & Invoice' }))
    expect(onRouteChange).toHaveBeenCalledWith({ tab: 'documents' })
  })

  it('supports keyboard tab navigation without local route drift', () => {
    const onRouteChange = vi.fn()
    render(<ProjectDetailWorkspace project={project} tab="presensi" onRouteChange={onRouteChange} onBack={vi.fn()} transactions={<p>Ledger</p>} presensi={<p>Presensi</p>} documents={<p>Dokumen</p>} />)
    const tab = screen.getByRole('tab', { name: 'Presensi' })
    tab.focus()
    fireEvent.keyDown(tab, { key: 'ArrowRight' })
    expect(screen.getByRole('tab', { name: 'Quotation & Invoice' })).toHaveFocus()
    expect(onRouteChange).toHaveBeenCalledWith({ tab: 'documents' })
  })

  it('offers lifecycle actions only when project writes are advertised', async () => {
    const onEdit = vi.fn()
    const onStatusChange = vi.fn()
    const onDelete = vi.fn()
    const { rerender } = render(<ProjectDetailWorkspace project={project} tab="documents" onRouteChange={vi.fn()} onBack={vi.fn()} transactions={null} presensi={null} documents={null} capabilities={{ projectWrites: false, documentWrites: false, transactionCorrections: false, transactionReversals: false, hardDelete: false }} onEdit={onEdit} onStatusChange={onStatusChange} onDelete={onDelete} />)
    expect(screen.queryByRole('button', { name: 'Ubah Project' })).toBeNull()
    expect(screen.getByText('Project hanya bisa dilihat saat ini.')).toBeTruthy()

    rerender(<ProjectDetailWorkspace project={project} tab="documents" onRouteChange={vi.fn()} onBack={vi.fn()} transactions={null} presensi={null} documents={null} capabilities={{ projectWrites: true, documentWrites: true, transactionCorrections: false, transactionReversals: false, hardDelete: true }} onEdit={onEdit} onStatusChange={onStatusChange} onDelete={onDelete} />)
    fireEvent.click(screen.getByRole('button', { name: 'Ubah Project' }))
    expect(screen.getByText('Selesai', { selector: '.project-action-label' })).toBeTruthy()
    expect(screen.getByText('Batal', { selector: '.project-action-label' })).toBeTruthy()
    expect(screen.getByText('Hapus', { selector: '.project-action-label' })).toBeTruthy()
    expect(screen.queryByText('Selesaikan Project', { selector: '.project-action-label' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Batalkan Project' }))
    fireEvent.click(within(screen.getByRole('alertdialog', { name: 'Batalkan Project?' })).getByRole('button', { name: 'Batalkan Project' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Hapus Project selamanya' }))
    expect(onEdit).toHaveBeenCalledWith(project)
    expect(onStatusChange).toHaveBeenCalledWith('cancelled')
    expect(onDelete).toHaveBeenCalled()
  })

  it('requires cancellation confirmation and lets a cancelled project be reactivated', async () => {
    const onStatusChange = vi.fn()
    const props = {
      tab: 'overview' as const,
      onRouteChange: vi.fn(),
      onBack: vi.fn(),
      transactions: null,
      presensi: null,
      documents: null,
      capabilities: { projectWrites: true, documentWrites: false, transactionCorrections: false, transactionReversals: false, hardDelete: false },
      onStatusChange,
    }
    const { rerender } = render(<ProjectDetailWorkspace {...props} project={project} />)

    fireEvent.click(screen.getByRole('button', { name: 'Batalkan Project' }))
    const dialog = screen.getByRole('alertdialog', { name: 'Batalkan Project?' })
    expect(dialog).toHaveTextContent(project.name)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Batal' }))
    expect(onStatusChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Batalkan Project' }))
    fireEvent.click(within(screen.getByRole('alertdialog', { name: 'Batalkan Project?' })).getByRole('button', { name: 'Batalkan Project' }))
    expect(onStatusChange).toHaveBeenCalledWith('cancelled')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())

    rerender(<ProjectDetailWorkspace {...props} project={{ ...project, status: 'cancelled' }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Aktifkan Project' }))
    expect(onStatusChange).toHaveBeenLastCalledWith('active')
  })

  it('presents a legacy planned record as active with the active-project actions', () => {
    render(<ProjectDetailWorkspace
      project={{ ...project, status: 'planned' }}
      tab="overview"
      onRouteChange={vi.fn()}
      onBack={vi.fn()}
      transactions={null}
      presensi={null}
      documents={null}
      capabilities={{ projectWrites: true, documentWrites: false, transactionCorrections: false, transactionReversals: false, hardDelete: false }}
      onStatusChange={vi.fn()}
    />)

    expect(screen.getAllByText('Aktif', { selector: '.status-chip' })).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Selesaikan Project' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Aktifkan Project' })).toBeNull()
    expect(screen.queryByText('Direncanakan')).toBeNull()
  })
})
