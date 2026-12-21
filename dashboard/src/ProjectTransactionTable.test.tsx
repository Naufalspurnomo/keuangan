import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ProjectTransactionTable from './ProjectTransactionTable'
import { seedFinanceWorkspace } from './financeWorkspace'
import type { ProjectDocumentSession } from './projectDocumentApi'
import type { ProjectEvidenceApi } from './projectEvidenceApi'

afterEach(cleanup)

describe('Project transaction evidence', () => {
  it('uses the stable canonical identity after correction and permits read-only viewing', async () => {
    const workspace = seedFinanceWorkspace()
    const source = workspace.transactions.find((item) => item.project_id)!
    const project = workspace.projects.find((item) => item.id === source.project_id)!
    const root = '73e8f651-0bf7-4763-b06c-706f155f3439'
    const row = { ...source, id: 'new-revision', canonical_transaction_id: 'aa2cfd92-d134-48c4-b069-d903c83fc629', canonical_transaction_root_id: root, transaction_version: 2 }
    const item = { id: 'evidence-1', project_id: project.id, ledger_source_key: `canonical:${root}`, review_status: 'pending', original_name: 'nota.png' }
    const evidence = { list: vi.fn(async () => [item]) } as unknown as ProjectEvidenceApi
    render(<ProjectTransactionTable project={project} rows={[row]} projects={[project]} evidenceApi={evidence} session={{} as ProjectDocumentSession} canWriteEvidence={false} />)
    expect(await screen.findByRole('button', { name: 'Lihat foto bukti transaksi' })).toBeInTheDocument()
    expect(screen.queryByText('Review bukti')).toBeNull()
    expect(screen.queryByLabelText('Tambah foto bukti transaksi')).toBeNull()
  })

  it('shows all evidence attached to a transaction', async () => {
    const workspace = seedFinanceWorkspace()
    const row = workspace.transactions.find((item) => item.project_id)!
    const project = workspace.projects.find((item) => item.id === row.project_id)!
    const item = { id: 'evidence-1', project_id: project.id, ledger_source_key: row.id, review_status: 'approved', original_name: 'nota-1.png' }
    const evidence = { list: vi.fn(async () => [item]) } as unknown as ProjectEvidenceApi
    render(<ProjectTransactionTable project={project} rows={[row]} projects={[project]} evidenceApi={evidence} session={{} as ProjectDocumentSession} canWriteEvidence={false} />)
    expect(await screen.findByRole('button', { name: 'Lihat foto bukti transaksi' })).toBeInTheDocument()
  })

  it('uploads against the root and fails closed if a canonical root is missing', async () => {
    const workspace = seedFinanceWorkspace()
    const source = workspace.transactions.find((item) => item.project_id)!
    const project = workspace.projects.find((item) => item.id === source.project_id)!
    const root = '73e8f651-0bf7-4763-b06c-706f155f3439'
    const row = { ...source, canonical_transaction_id: 'aa2cfd92-d134-48c4-b069-d903c83fc629', canonical_transaction_root_id: root, transaction_version: 2 }
    const evidence = { list: vi.fn(async () => []), upload: vi.fn(async () => ({})) } as unknown as ProjectEvidenceApi
    const session = { csrfToken: 'local', capabilities: { documentWrites: true } } as ProjectDocumentSession
    const view = render(<ProjectTransactionTable project={project} rows={[row]} projects={[project]} evidenceApi={evidence} session={session} />)
    const file = new File(['test'], 'nota.png', { type: 'image/png' })
    fireEvent.change(await screen.findByLabelText('Tambah foto bukti transaksi'), { target: { files: [file] } })
    await waitFor(() => expect(evidence.upload).toHaveBeenCalledWith(project.id, `canonical:${root}`, expect.any(File), session))
    view.rerender(<ProjectTransactionTable project={project} rows={[{ ...row, canonical_transaction_root_id: null }]} projects={[project]} evidenceApi={evidence} session={session} canWriteEvidence={false} />)
    expect(screen.queryByLabelText('Tambah foto bukti transaksi')).toBeNull()
    expect(screen.getByText('Belum ada foto')).toBeInTheDocument()
  })
  it('sorts by transaction date with the newest first and lets the user reverse the order', async () => {
    const workspace = seedFinanceWorkspace()
    const source = workspace.transactions.find((item) => item.project_id)!
    const project = workspace.projects.find((item) => item.id === source.project_id)!
    const rows = [
      { ...source, id: 'old', notes: 'Transaksi lama', date: '2026-01-01', created_at: '2026-01-01T10:00:00.000Z' },
      { ...source, id: 'same-early', notes: 'Hari sama lebih awal', date: '2026-12-04', created_at: '2026-12-04T08:00:00.000Z' },
      { ...source, id: 'same-late', notes: 'Hari sama lebih baru', date: '2026-12-04', created_at: '2026-12-04T09:00:00.000Z' },
    ]
    const originalOrder = rows.map((row) => row.id)
    const evidence = { list: vi.fn(async () => []) } as unknown as ProjectEvidenceApi
    render(<ProjectTransactionTable project={project} rows={rows} projects={[project]} evidenceApi={evidence} session={{} as ProjectDocumentSession} onEdit={vi.fn()} onDelete={vi.fn()} />)
    await screen.findAllByLabelText('Tambah foto bukti transaksi')
    const bodyRows = () => within(screen.getByRole('table')).getAllByRole('row').slice(1).map((row) => row.textContent)
    expect(bodyRows()[0]).toContain('Hari sama lebih baru')
    expect(bodyRows()[1]).toContain('Hari sama lebih awal')
    expect(bodyRows()[2]).toContain('Transaksi lama')
    fireEvent.click(screen.getByRole('button', { name: 'Urutkan transaksi' }))
    expect(screen.getByRole('button', { name: 'Terbaru' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Terlama' }))
    expect(bodyRows()[0]).toContain('Transaksi lama')
    expect(bodyRows()[2]).toContain('Hari sama lebih baru')
    expect(rows.map((row) => row.id)).toEqual(originalOrder)
    fireEvent.click(screen.getByRole('button', { name: 'Urutkan transaksi' }))
    fireEvent.keyDown(screen.getByRole('button', { name: 'Terlama' }), { key: 'Escape' })
    expect(screen.queryByRole('group', { name: 'Urutan transaksi' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Urutkan transaksi' })).toHaveFocus()
  })

  it('keeps receipt upload available without showing expense classification controls', async () => {
    const workspace = seedFinanceWorkspace()
    const row = workspace.transactions.find((item) => item.project_id && item.direction === 'expense')!
    const project = workspace.projects.find((item) => item.id === row.project_id)!
    const evidence = { list: vi.fn(async () => []) } as unknown as ProjectEvidenceApi
    render(<ProjectTransactionTable project={project} rows={[row]} projects={[project]} evidenceApi={evidence} session={{} as ProjectDocumentSession} onEdit={vi.fn()} onDelete={vi.fn()} />)
    expect(await screen.findByLabelText('Tambah foto bukti transaksi')).toBeInTheDocument()
    expect(screen.queryByText('Tinjau biaya')).toBeNull()
    expect(screen.queryByText('Bukan biaya')).toBeNull()
  })

  it('shows replace and remove controls for the single transaction photo', async () => {
    const workspace = seedFinanceWorkspace()
    const row = workspace.transactions.find((item) => item.project_id)!
    const project = workspace.projects.find((item) => item.id === row.project_id)!
    const item = { id: 'evidence-1', project_id: project.id, ledger_source_key: row.id, review_status: 'pending', lock_version: 0 }
    const evidence = { list: vi.fn(async () => [item]), replace: vi.fn(async () => item), remove: vi.fn(async () => undefined) } as unknown as ProjectEvidenceApi
    const session = { csrfToken: 'local', capabilities: { documentWrites: true } } as ProjectDocumentSession
    vi.stubGlobal('confirm', vi.fn(() => true))
    render(<ProjectTransactionTable project={project} rows={[row]} projects={[project]} evidenceApi={evidence} session={session} />)
    expect(await screen.findByRole('button', { name: 'Lihat foto bukti transaksi' })).toBeInTheDocument()
    expect(screen.getByLabelText('Ganti foto bukti transaksi')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Hapus foto' }))
    await waitFor(() => expect(evidence.remove).toHaveBeenCalledWith(item, expect.any(String), session))
  })
  it('uploads evidence on the matching transaction and shows its review state', async () => {
    const workspace = seedFinanceWorkspace()
    const row = workspace.transactions.find((item) => item.project_id)!
    const project = workspace.projects.find((item) => item.id === row.project_id)!
    const item = { id: 'evidence-1', project_id: project.id, ledger_source_key: row.id, review_status: 'pending' }
    const evidence = { list: vi.fn().mockResolvedValueOnce([]).mockResolvedValue([item]), upload: vi.fn(async () => item), review: vi.fn(), download: vi.fn() } as unknown as ProjectEvidenceApi
    const session = { csrfToken: 'local', capabilities: { documentWrites: true } } as ProjectDocumentSession
    render(<ProjectTransactionTable project={project} rows={[row]} projects={[project]} evidenceApi={evidence} session={session} onEdit={vi.fn()} onDelete={vi.fn()} />)
    const input = (await screen.findAllByLabelText('Tambah foto bukti transaksi'))[0]
    const file = new File(['test'], 'nota.png', { type: 'image/png' })
    fireEvent.change(input, { target: { files: [file] } })
    await waitFor(() => expect(evidence.upload).toHaveBeenCalledWith(project.id, row.id, file, session))
    expect(await screen.findByRole('button', { name: 'Lihat foto bukti transaksi' })).toBeTruthy()
    expect(screen.getByText('Ganti foto')).toBeTruthy()
  })
  it('does not offer uploads when the existing evidence list is unavailable', async () => {
    const workspace = seedFinanceWorkspace()
    const row = workspace.transactions.find((item) => item.project_id)!
    const project = workspace.projects.find((item) => item.id === row.project_id)!
    const evidence = { list: vi.fn(async () => { throw new Error('offline') }) } as unknown as ProjectEvidenceApi
    render(<ProjectTransactionTable project={project} rows={[row]} projects={[project]} evidenceApi={evidence} session={{} as ProjectDocumentSession} onEdit={vi.fn()} onDelete={vi.fn()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Daftar bukti belum dapat dimuat')
    expect(screen.queryByLabelText('Tambah foto bukti transaksi')).toBeNull()
  })
})
