import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ProjectTransactionTable from './ProjectTransactionTable'
import { seedFinanceWorkspace } from './financeWorkspace'
import type { ProjectDocumentSession } from './projectDocumentApi'
import type { ProjectEvidenceApi } from './projectEvidenceApi'

afterEach(cleanup)

describe('Project transaction evidence', () => {
  const session = {} as ProjectDocumentSession
  const evidenceItem = (projectId: string, source: string) => ({
    id: '44444444-4444-4444-8444-444444444444', project_id: projectId, ledger_source_key: source,
    mime_type: 'image/png' as const, byte_size: 12, sha256: 'a'.repeat(64), original_name: 'nota.png',
    created_at: '2026-11-10T00:00:00Z', lock_version: 0,
  })

  it('uses the stable canonical identity and exposes view-only evidence', async () => {
    const workspace = seedFinanceWorkspace()
    const source = workspace.transactions.find((item) => item.project_id)!
    const project = workspace.projects.find((item) => item.id === source.project_id)!
    const root = '73e8f651-0bf7-4763-b06c-706f155f3439'
    const row = { ...source, id: 'new-revision', canonical_transaction_id: 'aa2cfd92-d134-48c4-b069-d903c83fc629', canonical_transaction_root_id: root, transaction_version: 2 }
    const evidence = { list: vi.fn(async () => [evidenceItem(project.id, `canonical:${root}`)]), download: vi.fn() } as unknown as ProjectEvidenceApi
    render(<ProjectTransactionTable project={project} rows={[row]} projects={[project]} evidenceApi={evidence} session={session} />)
    expect(await screen.findByRole('button', { name: 'Lihat foto bukti transaksi' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Tambah foto bukti transaksi')).toBeNull()
    expect(screen.queryByText('Ganti foto')).toBeNull()
    expect(screen.queryByText('Hapus foto')).toBeNull()
  })

  it('keeps a missing-photo state unresolved while evidence is loading', async () => {
    const workspace = seedFinanceWorkspace()
    const row = workspace.transactions.find((item) => item.project_id)!
    const project = workspace.projects.find((item) => item.id === row.project_id)!
    const evidence = { list: vi.fn(() => new Promise<never>(() => undefined)) } as unknown as ProjectEvidenceApi
    render(<ProjectTransactionTable project={project} rows={[row]} projects={[project]} evidenceApi={evidence} session={session} />)
    expect(screen.getByText('Memuat bukti…')).toBeInTheDocument()
    expect(screen.queryByText('Belum ada foto')).toBeNull()
  })

  it('does not expose evidence mutation controls in the transaction table', async () => {
    const workspace = seedFinanceWorkspace()
    const row = workspace.transactions.find((item) => item.project_id)!
    const project = workspace.projects.find((item) => item.id === row.project_id)!
    const evidence = { list: vi.fn(async () => [evidenceItem(project.id, row.id)]), download: vi.fn() } as unknown as ProjectEvidenceApi
    render(<ProjectTransactionTable project={project} rows={[row]} projects={[project]} evidenceApi={evidence} session={session} onEdit={vi.fn()} onDelete={vi.fn()} />)
    expect(await screen.findByRole('button', { name: 'Lihat foto bukti transaksi' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Ganti foto bukti transaksi')).toBeNull()
    expect(screen.queryByLabelText('Tambah foto bukti transaksi')).toBeNull()
  })

  it('uploads a photo for a transaction without one when the session can write evidence', async () => {
    const workspace = seedFinanceWorkspace()
    const row = workspace.transactions.find((item) => item.project_id)!
    const project = workspace.projects.find((item) => item.id === row.project_id)!
    const evidence = { list: vi.fn(async () => []), upload: vi.fn(async () => evidenceItem(project.id, row.id)), download: vi.fn() } as unknown as ProjectEvidenceApi
    render(<ProjectTransactionTable project={project} rows={[row]} projects={[project]} evidenceApi={evidence} session={session} canWriteEvidence />)
    const input = await screen.findByLabelText('Tambah foto bukti transaksi')
    const file = new File(['nota'], 'nota.png', { type: 'image/png' })
    fireEvent.change(input, { target: { files: [file] } })
    await waitFor(() => expect(evidence.upload).toHaveBeenCalledWith(project.id, row.id, expect.any(File), session))
    await waitFor(() => expect(evidence.list).toHaveBeenCalledTimes(2))
  })

  it('replaces an existing photo when the session can write evidence', async () => {
    const workspace = seedFinanceWorkspace()
    const row = workspace.transactions.find((item) => item.project_id)!
    const project = workspace.projects.find((item) => item.id === row.project_id)!
    const item = evidenceItem(project.id, row.id)
    const evidence = { list: vi.fn(async () => [item]), replace: vi.fn(async () => item), download: vi.fn() } as unknown as ProjectEvidenceApi
    render(<ProjectTransactionTable project={project} rows={[row]} projects={[project]} evidenceApi={evidence} session={session} canWriteEvidence />)
    const input = await screen.findByLabelText('Ganti foto bukti transaksi')
    const file = new File(['nota'], 'nota.png', { type: 'image/png' })
    fireEvent.change(input, { target: { files: [file] } })
    await waitFor(() => expect(evidence.replace).toHaveBeenCalledWith(item, expect.any(File), 'Ganti foto bukti transaksi', session))
  })

  it('fails closed when the evidence list is unavailable', async () => {
    const workspace = seedFinanceWorkspace()
    const row = workspace.transactions.find((item) => item.project_id)!
    const project = workspace.projects.find((item) => item.id === row.project_id)!
    const evidence = { list: vi.fn(async () => { throw new Error('offline') }) } as unknown as ProjectEvidenceApi
    render(<ProjectTransactionTable project={project} rows={[row]} projects={[project]} evidenceApi={evidence} session={session} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Foto bukti belum bisa dimuat')
    expect(screen.queryByText('Belum ada foto')).toBeNull()
  })
})
