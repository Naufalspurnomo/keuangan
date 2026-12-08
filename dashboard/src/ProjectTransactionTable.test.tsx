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
    expect(await screen.findByRole('button', { name: 'Lihat bukti' })).toBeInTheDocument()
    expect(screen.queryByText('Review bukti')).toBeNull()
    expect(screen.queryByLabelText(`Tambah bukti ${row.notes || row.id}`)).toBeNull()
  })

  it('shows all evidence attached to a transaction', async () => {
    const workspace = seedFinanceWorkspace()
    const row = workspace.transactions.find((item) => item.project_id)!
    const project = workspace.projects.find((item) => item.id === row.project_id)!
    const items = ['nota-1.png', 'nota-2.png'].map((name, index) => ({ id: `evidence-${index}`, project_id: project.id, ledger_source_key: row.id, review_status: 'approved', original_name: name }))
    const evidence = { list: vi.fn(async () => items) } as unknown as ProjectEvidenceApi
    render(<ProjectTransactionTable project={project} rows={[row]} projects={[project]} evidenceApi={evidence} session={{} as ProjectDocumentSession} canWriteEvidence={false} />)
    expect(await screen.findByRole('button', { name: 'Lihat bukti nota-1.png' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Lihat bukti nota-2.png' })).toBeInTheDocument()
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
    fireEvent.change(await screen.findByLabelText(`Tambah bukti ${row.notes || row.id}`), { target: { files: [file] } })
    await waitFor(() => expect(evidence.upload).toHaveBeenCalledWith(project.id, `canonical:${root}`, file, session))
    view.rerender(<ProjectTransactionTable project={project} rows={[{ ...row, canonical_transaction_root_id: null }]} projects={[project]} evidenceApi={evidence} session={session} />)
    expect(screen.queryByLabelText(`Tambah bukti ${row.notes || row.id}`)).toBeNull()
    expect(screen.getByText('Bukti belum tersedia')).toBeInTheDocument()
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
    await screen.findByLabelText('Tambah bukti Transaksi lama')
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
    expect(await screen.findByLabelText(`Tambah bukti ${row.notes || row.id}`)).toBeInTheDocument()
    expect(screen.queryByText('Tinjau biaya')).toBeNull()
    expect(screen.queryByText('Bukan biaya')).toBeNull()
  })

  it('requires a reason in the dashboard dialog before rejecting evidence', async () => {
    const workspace = seedFinanceWorkspace()
    const row = workspace.transactions.find((item) => item.project_id)!
    const project = workspace.projects.find((item) => item.id === row.project_id)!
    const item = { id: 'evidence-1', project_id: project.id, ledger_source_key: row.id, review_status: 'pending' }
    const evidence = { list: vi.fn(async () => [item]), review: vi.fn(async () => item) } as unknown as ProjectEvidenceApi
    const session = { csrfToken: 'local', capabilities: { documentWrites: true } } as ProjectDocumentSession
    render(<ProjectTransactionTable project={project} rows={[row]} projects={[project]} evidenceApi={evidence} session={session} onEdit={vi.fn()} onDelete={vi.fn()} />)
    fireEvent.click(await screen.findByText('Review bukti'))
    fireEvent.click(screen.getByRole('button', { name: 'Tolak' }))
    const dialog = screen.getByRole('dialog', { name: 'Tolak bukti' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tolak bukti' }))
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Alasan penolakan wajib diisi')
    expect(evidence.review).not.toHaveBeenCalled()
    fireEvent.change(within(dialog).getByLabelText('Alasan penolakan'), { target: { value: 'Nominal tidak terbaca' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tolak bukti' }))
    await waitFor(() => expect(evidence.review).toHaveBeenCalledWith(item, 'rejected', 'Nominal tidak terbaca', session))
  })
  it('uploads evidence on the matching transaction and shows its review state', async () => {
    const workspace = seedFinanceWorkspace()
    const row = workspace.transactions.find((item) => item.project_id)!
    const project = workspace.projects.find((item) => item.id === row.project_id)!
    const item = { id: 'evidence-1', project_id: project.id, ledger_source_key: row.id, review_status: 'pending' }
    const evidence = { list: vi.fn().mockResolvedValueOnce([]).mockResolvedValue([item]), upload: vi.fn(async () => item), review: vi.fn(), download: vi.fn() } as unknown as ProjectEvidenceApi
    const session = { csrfToken: 'local', capabilities: { documentWrites: true } } as ProjectDocumentSession
    render(<ProjectTransactionTable project={project} rows={[row]} projects={[project]} evidenceApi={evidence} session={session} onEdit={vi.fn()} onDelete={vi.fn()} />)
    const input = await screen.findByLabelText(`Tambah bukti ${row.notes || row.id}`)
    const file = new File(['test'], 'nota.png', { type: 'image/png' })
    fireEvent.change(input, { target: { files: [file] } })
    await waitFor(() => expect(evidence.upload).toHaveBeenCalledWith(project.id, row.id, file, session))
    expect(await screen.findByText('Menunggu review')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Lihat bukti' })).toBeTruthy()
  })
  it('does not offer uploads when the existing evidence list is unavailable', async () => {
    const workspace = seedFinanceWorkspace()
    const row = workspace.transactions.find((item) => item.project_id)!
    const project = workspace.projects.find((item) => item.id === row.project_id)!
    const evidence = { list: vi.fn(async () => { throw new Error('offline') }) } as unknown as ProjectEvidenceApi
    render(<ProjectTransactionTable project={project} rows={[row]} projects={[project]} evidenceApi={evidence} session={{} as ProjectDocumentSession} onEdit={vi.fn()} onDelete={vi.fn()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Daftar bukti belum dapat dimuat')
    expect(screen.queryByLabelText(`Tambah bukti ${row.notes || row.id}`)).toBeNull()
  })
})
