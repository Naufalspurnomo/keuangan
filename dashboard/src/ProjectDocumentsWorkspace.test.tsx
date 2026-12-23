import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'

import ProjectDocumentsWorkspace from './ProjectDocumentsWorkspace'
import { createEmptyDocumentDraft, createEmptyProjectDraft, type ProjectDocumentRecord, type ProjectDocumentRoute, type ProjectRecord } from './projectDocuments'
import type { ProjectDocumentApi, ProjectDocumentSession } from './projectDocumentApi'
import { seedFinanceWorkspace } from './financeWorkspace'

const project: ProjectRecord = {
  ...createEmptyProjectDraft('2026-11-03'),
  id: '018f9ca2-355a-4d66-b1d5-4d4be6e2f321',
  name: 'Lobby Marvell',
  client_name: 'PT Marvell',
  issuer_key: 'cv-holla-berkreasi',
  status: 'active',
  wallet: 'CV HB(101)',
  company: 'HOLLA',
  lock_version: 1,
  archived_at: null,
  created_at: '2026-11-03T10:00:00Z',
  updated_at: '2026-11-03T10:00:00Z',
}

const baseDraft = createEmptyDocumentDraft(project.id, 'sales_order', '2026-11-03')
const draft: ProjectDocumentRecord = {
  ...baseDraft,
  id: '22222222-2222-4222-8222-222222222222',
  status: 'draft',
  number: null,
  currency: 'IDR',
  totals: { lines: [], subtotal: 0, document_discount: 0, taxable_base: 0, tax: 0, total: 0 },
  lock_version: 1,
  revised_from_id: null,
  superseded_by_id: null,
  void_reason: null,
  issued_at: null,
  created_at: '2026-11-03T10:00:00Z',
  updated_at: '2026-11-03T10:00:00Z',
}

const issued: ProjectDocumentRecord = {
  ...draft,
  id: '33333333-3333-4333-8333-333333333333',
  type: 'invoice',
  invoice_kind: 'DP',
  status: 'issued',
  number: 'INV/HW/2026/000001',
  lock_version: 2,
  issued_at: '2026-11-03T11:00:00Z',
}

const paymentSummary = {
  project_id: project.id,
  contract_total: 1_000_000,
  invoiced_total: 400_000,
  unbilled_total: 600_000,
  paid_total: 200_000,
  contract_outstanding: 800_000,
  overpaid_total: 0,
  unapplied_total: 0,
  payment_status: 'PARTIALLY_PAID' as const,
  invoices: [{
    invoice_id: issued.id,
    invoice_kind: 'DP' as const,
    official_number: issued.number!,
    due_date: '2026-11-10',
    invoice_total: 400_000,
    paid_total: 200_000,
    outstanding: 200_000,
    payment_status: 'PARTIALLY_PAID' as const,
  }],
}

const session: ProjectDocumentSession = {
  csrfToken: 'csrf-token-with-16-chars',
  capabilities: { projectWrites: true, documentWrites: true, transactionCorrections: false, transactionReversals: false },
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function api(overrides: Partial<ProjectDocumentApi> = {}): ProjectDocumentApi {
  const command = (result: ProjectDocumentRecord) => ({ idempotencyKey: 'idem-key-1234567890', payload: {}, submit: vi.fn(async () => result) })
  return {
    listProjects: vi.fn(),
    getProject: vi.fn(),
    createProject: vi.fn(),
    updateProject: vi.fn(),
    setProjectStatus: vi.fn(),
    deleteProject: vi.fn(),
    listDocuments: vi.fn(async () => ({ documents: [draft, issued], capabilities: session.capabilities })),
    getPaymentSummary: vi.fn(async () => paymentSummary),
    getReceiptOptions: vi.fn(async () => ({
      invoices: paymentSummary.invoices,
      transactions: [{
        transaction_id: 'ledger:income-1',
        source_key: 'ledger:income-1',
        amount: 200_000,
        available_amount: 200_000,
        description: 'Transfer DP BCA',
        transaction_date: '2026-11-03',
      }],
    })),
    getDocument: vi.fn(async () => draft),
    createDocument: vi.fn(() => command(draft)),
    updateDocument: vi.fn(() => command(draft)),
    issueDocument: vi.fn(() => command({ ...draft, status: 'issued', number: 'SO/HW/2026/000001' })),
    voidDocument: vi.fn(() => command({ ...issued, status: 'void', void_reason: 'Nilai keliru' })),
    reviseDocument: vi.fn(() => command({ ...issued, id: '44444444-4444-4444-8444-444444444444', status: 'draft', number: null })),
    downloadDocument: vi.fn(async () => new Blob(['%PDF-'], { type: 'application/pdf' })),
    ...overrides,
  } as ProjectDocumentApi
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('ProjectDocumentsWorkspace', () => {
  it('offers to open the existing receipt when the invoice payment is already fully documented', async () => {
    const receipt: ProjectDocumentRecord = { ...draft, id: 'receipt-1', type: 'receipt', status: 'issued', applies_to_invoice_id: issued.id, allocations: [{ source_key: 'income-1', transaction_id: 'income-1', amount: 200_000 }] }
    const subject = api({ listDocuments: vi.fn(async () => ({ documents: [draft, issued, receipt], capabilities: session.capabilities })) })
    const onRouteChange = vi.fn()
    render(<ProjectDocumentsWorkspace project={project} api={subject} session={session} route={{ projectId: project.id, tab: 'documents' }} onRouteChange={onRouteChange} paymentRevision="1" />)
    fireEvent.click(await screen.findByRole('button', { name: `Buka kuitansi ${issued.number}` }))
    expect(onRouteChange).toHaveBeenCalledWith({ tab: 'documents', projectId: project.id, document: receipt.id })
    expect(screen.queryByRole('button', { name: `Buat kuitansi ${issued.number}` })).toBeNull()
  })
  it('shows a review state instead of a definitive paid balance for inconsistent local records', async () => {
    const localApi = api({ getPaymentSummary: vi.fn(async () => ({ ...paymentSummary, local_review_needed: true })) })
    render(<ProjectDocumentsWorkspace project={project} api={localApi} session={session} route={{ projectId: project.id, tab: 'documents' }} onRouteChange={vi.fn()} paymentRevision="1" />)
    expect(await screen.findByText(/Data kontrak atau pembayaran perlu diperiksa/)).toHaveAttribute('role', 'alert')
    expect(screen.getByText('Sudah dibayar').parentElement).toHaveTextContent('—')
    expect(screen.getByText('Belum dibayar').parentElement).toHaveTextContent('—')
    expect(screen.getByText('Pembayaran perlu diperiksa.')).toBeVisible()
  })
  it('does not repeat the current contract in the document list when it already has a shortcut', async () => {
    render(<ProjectDocumentsWorkspace project={project} api={api()} session={session} route={{ projectId: project.id, tab: 'documents' }} onRouteChange={vi.fn()} paymentRevision="1" />)
    expect(await screen.findByRole('button', { name: 'Isi nilai kontrak' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Buka Sales Order draf' })).toBeNull()
    expect(screen.getByRole('button', { name: `Buka ${issued.number}` })).toBeInTheDocument()
    expect(screen.queryByRole('article', { name: issued.number! })).toBeNull()
  })
  it('lets an existing income be linked to an invoice without making a new transaction', async () => {
    const income = seedFinanceWorkspace().transactions.find((row) => row.direction === 'income')!
    const onLinkPayment = vi.fn(() => true)
    render(<ProjectDocumentsWorkspace project={project} api={api()} session={session} route={{ projectId: project.id, tab: 'documents' }} onRouteChange={vi.fn()} paymentRevision="1" onRecordPayment={vi.fn()} paymentCandidates={[income]} onLinkPayment={onLinkPayment} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Pakai pemasukan tercatat' }))
    fireEvent.change(screen.getByLabelText('Pilih pemasukan'), { target: { value: income.id } })
    fireEvent.click(screen.getByRole('button', { name: 'Hubungkan' }))
    expect(onLinkPayment).toHaveBeenCalledWith(expect.objectContaining({ invoice_id: issued.id }), income)
  })
  it('offers a receipt as an option after recording a local payment', async () => {
    render(<ProjectDocumentsWorkspace project={project} api={api()} session={session} route={{ projectId: project.id, tab: 'documents' }} onRouteChange={vi.fn()} paymentRevision="1" recentPayment={{ projectId: project.id, transactionId: 'ledger:income-1', amount: 200_000 }} />)
    expect(await screen.findByText('Kuitansi dapat dibuat sekarang atau nanti.')).toBeVisible()
  })
  it('ignores stale list responses after switching projects', async () => {
    const oldList = deferred<Awaited<ReturnType<ProjectDocumentApi['listDocuments']>>>()
    const oldSummary = deferred<Awaited<ReturnType<ProjectDocumentApi['getPaymentSummary']>>>()
    const nextProject = { ...project, id: '55555555-5555-4555-8555-555555555555', name: 'Project Baru' }
    const nextDocument = { ...draft, id: '66666666-6666-4666-8666-666666666666', project_id: nextProject.id }
    const subject = api({
      listDocuments: vi.fn((projectId) => projectId === project.id
        ? oldList.promise
        : Promise.resolve({ documents: [nextDocument], capabilities: session.capabilities })),
      getPaymentSummary: vi.fn((projectId) => projectId === project.id
        ? oldSummary.promise
        : Promise.resolve({ ...paymentSummary, project_id: nextProject.id })),
    })
    const { rerender } = render(
      <ProjectDocumentsWorkspace project={project} api={subject} session={session} route={{ tab: 'documents' }} onRouteChange={vi.fn()} />,
    )

    rerender(<ProjectDocumentsWorkspace project={nextProject} api={subject} session={session} route={{ tab: 'documents' }} onRouteChange={vi.fn()} />)
    expect(await screen.findByRole('article', { name: 'Sales Order draf' })).toBeTruthy()

    await act(async () => {
      oldList.resolve({ documents: [issued], capabilities: session.capabilities })
      oldSummary.resolve(paymentSummary)
      await Promise.all([oldList.promise, oldSummary.promise])
    })

    expect(screen.getByRole('article', { name: 'Sales Order draf' })).toBeTruthy()
    expect(screen.queryByText('INV/HW/2026/000001')).toBeNull()
  })

  it('renders loading, empty, error, and retry states', async () => {
    const loading = deferred<Awaited<ReturnType<ProjectDocumentApi['listDocuments']>>>()
    const subject = api({ listDocuments: vi.fn(() => loading.promise) })
    const { rerender } = render(<ProjectDocumentsWorkspace project={project} api={subject} session={session} route={{ tab: 'documents' }} onRouteChange={vi.fn()} />)
    expect(screen.getByText('Memuat dokumen…')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Penawaran & pembayaran' })).toBeTruthy()
    expect(subject.listDocuments).toHaveBeenCalledTimes(1)
    expect(subject.getPaymentSummary).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Buat invoice' })).toBeEnabled()
    loading.resolve({ documents: [], capabilities: session.capabilities })
    expect(await screen.findByText('Belum ada Invoice atau kuitansi.')).toBeTruthy()
    expect(screen.getByText('Belum ada Invoice atau kuitansi.')).toBeTruthy()

    const broken = api({ listDocuments: vi.fn(async () => { throw new Error('offline') }) })
    rerender(<ProjectDocumentsWorkspace project={project} api={broken} session={session} route={{ tab: 'documents' }} onRouteChange={vi.fn()} />)
    expect(await screen.findByText(/Dokumen belum dapat dimuat\. Periksa koneksi/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Coba lagi' }))
    expect(broken.listDocuments).toHaveBeenCalledTimes(2)
  })

  it('lists totals, opens documents, and advertises only real create actions', async () => {
    const onRouteChange = vi.fn()
    render(<ProjectDocumentsWorkspace project={project} api={api()} session={session} route={{ tab: 'documents' }} onRouteChange={onRouteChange} />)
    expect(await screen.findByText('INV/HW/2026/000001')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Penawaran & pembayaran' })).toBeTruthy()
    expect(screen.getByText('Quotation dan invoice tidak mencatat kas. Kuitansi memakai transaksi pemasukan yang sudah tercatat.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Buat invoice' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Buat kuitansi' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Sales Order baru/ })).toBeNull()
    const salesOrderCard = screen.getByRole('article', { name: 'Sales Order draf' })
    expect(within(salesOrderCard).getByText('Draf')).toBeTruthy()
    expect(within(salesOrderCard).getByText('Sales Order')).toBeTruthy()
    expect(within(salesOrderCard).getByText('Sales Order draf')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Buka Sales Order draf' }))
    expect(onRouteChange).toHaveBeenCalledWith(expect.objectContaining({ document: draft.id }))
  })

  it('shows receipt loading immediately and blocks duplicate clicks while options load', async () => {
    const options = deferred<Awaited<ReturnType<ProjectDocumentApi['getReceiptOptions']>>>()
    const subject = api({ getReceiptOptions: vi.fn(() => options.promise) })
    const onRouteChange = vi.fn()
    const { rerender } = render(
      <ProjectDocumentsWorkspace project={project} api={subject} session={session} route={{ tab: 'documents' }} onRouteChange={onRouteChange} />,
    )
    await screen.findByText('INV/HW/2026/000001')

    const receiptButton = screen.getByRole('button', { name: 'Buat kuitansi' })
    fireEvent.click(receiptButton)
    expect(onRouteChange).toHaveBeenCalledTimes(1)

    rerender(
      <ProjectDocumentsWorkspace project={project} api={subject} session={session} route={{ tab: 'documents', type: 'receipt' }} onRouteChange={onRouteChange} />,
    )
    expect(screen.getByRole('button', { name: 'Menyiapkan kuitansi…' })).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent('Menyiapkan kuitansi')
    fireEvent.click(screen.getByRole('button', { name: 'Menyiapkan kuitansi…' }))
    expect(onRouteChange).toHaveBeenCalledTimes(1)

    options.resolve({ invoices: paymentSummary.invoices, transactions: [] })
    expect(await screen.findByText('Kuitansi belum bisa dibuat')).toBeTruthy()
  })

  it('lets admin target an invoice and allocate an available project payment', async () => {
    const subject = api()
    render(<ProjectDocumentsWorkspace project={project} api={subject} session={session} route={{ tab: 'documents', type: 'receipt' }} onRouteChange={vi.fn()} />)
    const target = await screen.findByRole('combobox', { name: 'Invoice tujuan' })
    fireEvent.change(target, { target: { value: issued.id } })
    fireEvent.click(screen.getByRole('checkbox'))
    expect(screen.getByLabelText('Nominal kuitansi Transfer DP BCA')).toHaveValue('Rp 200.000')
    fireEvent.click(screen.getByRole('button', { name: 'Simpan draf' }))
    await waitFor(() => expect(subject.createDocument).toHaveBeenCalledWith(expect.objectContaining({
      type: 'receipt',
      applies_to_invoice_id: issued.id,
      allocations: [expect.objectContaining({ source_key: 'ledger:income-1', amount: 200_000 })],
    })))
  })

  it('opens a receipt with the chosen invoice and payment already selected', async () => {
    const onRouteChange = vi.fn()
    const onDismiss = vi.fn()
    const subject = api()
    const recentPayment = { projectId: project.id, transactionId: 'ledger:income-1', invoiceId: issued.id, amount: 200_000 }
    const { rerender } = render(<ProjectDocumentsWorkspace project={project} api={subject} session={session} route={{ tab: 'documents' }} onRouteChange={onRouteChange} recentPayment={recentPayment} onDismissRecentPayment={onDismiss} />)
    const banner = await screen.findByRole('region', { name: 'Pemasukan baru tercatat' })
    fireEvent.click(within(banner).getByRole('button', { name: 'Buat kuitansi' }))
    expect(onDismiss).toHaveBeenCalledOnce()
    expect(onRouteChange).toHaveBeenCalledWith({ tab: 'documents', projectId: project.id, type: 'receipt' })
    rerender(<ProjectDocumentsWorkspace project={project} api={subject} session={session} route={{ tab: 'documents', type: 'receipt' }} onRouteChange={onRouteChange} onDismissRecentPayment={onDismiss} />)
    expect(await screen.findByRole('combobox', { name: 'Invoice tujuan' })).toHaveValue(issued.id)
    expect(screen.getByRole('checkbox')).toBeChecked()
    fireEvent.click(screen.getByRole('button', { name: 'Simpan draf' }))
    await waitFor(() => expect(subject.createDocument).toHaveBeenCalledWith(expect.objectContaining({ applies_to_invoice_id: issued.id, allocations: [expect.objectContaining({ source_key: 'ledger:income-1', amount: 200_000 })] })))
  })

  it('retains the saved draft when quick issuing fails', async () => {
    const receipt: ProjectDocumentRecord = { ...draft, ...createEmptyDocumentDraft(project.id, 'receipt', '2026-11-03'), id: 'receipt-local-1', status: 'draft', allocations: [{ transaction_id: 'ledger:income-1', source_key: 'ledger:income-1', amount: 200_000, available_amount: 200_000, description: 'Transfer DP BCA', transaction_date: '2026-11-03' }] }
    const create = vi.fn(() => ({ idempotencyKey: 'create-key-123456', payload: {}, submit: vi.fn(async () => receipt) }))
    const issue = vi.fn(() => ({ idempotencyKey: 'issue-key-123456', payload: {}, submit: vi.fn(async () => { throw new Error('Penerbitan gagal') }) }))
    const subject = api({ createDocument: create, issueDocument: issue, getDocument: vi.fn(async () => receipt) })
    function TestWorkspace() {
      const [route, setRoute] = useState<ProjectDocumentRoute>({ tab: 'documents', projectId: project.id, type: 'receipt' })
      return <ProjectDocumentsWorkspace project={project} api={subject} session={session} route={route} onRouteChange={setRoute} quickIssueEnabled />
    }
    render(<TestWorkspace />)
    fireEvent.click(await screen.findByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: 'Simpan & terbitkan' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Draf sudah tersimpan')
    expect(create).toHaveBeenCalledTimes(1)
    expect(issue).toHaveBeenCalledTimes(1)
    expect(await screen.findByRole('button', { name: 'Simpan & terbitkan' })).toBeTruthy()
  })

  it('saves and issues an existing contract draft with its updated version', async () => {
    const contract = { ...draft, lines: [{ ...draft.lines[0], description: 'Pekerjaan mural', quantity: '1', unit: 'project', unit_price: 1_000_000 }] }
    const updated = { ...contract, lock_version: 2 }
    const createCommand = (record: ProjectDocumentRecord) => ({ idempotencyKey: 'shortcut-key-123456', payload: {}, submit: vi.fn(async () => record) })
    const update = vi.fn(() => createCommand(updated))
    const issue = vi.fn(() => createCommand({ ...updated, status: 'issued', number: 'SO/LOCAL/2026/0001' }))
    const subject = api({ getDocument: vi.fn().mockResolvedValueOnce(contract).mockResolvedValue(updated), updateDocument: update, issueDocument: issue })
    render(<ProjectDocumentsWorkspace project={project} api={subject} session={session} route={{ tab: 'documents', projectId: project.id, document: contract.id }} onRouteChange={vi.fn()} quickIssueEnabled />)
    fireEvent.click(await screen.findByRole('button', { name: 'Simpan & terbitkan' }))
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(issue).toHaveBeenCalledWith(contract.id, 2))
    expect(subject.createDocument).not.toHaveBeenCalled()
  })

  it('keeps the payment and invoice selection when receipt options must be retried', async () => {
    const options = await api().getReceiptOptions(project.id)
    const subject = api({ getReceiptOptions: vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(options) })
    function TestWorkspace() {
      const [route, setRoute] = useState<ProjectDocumentRoute>({ tab: 'documents', projectId: project.id })
      const [recent, setRecent] = useState({ projectId: project.id, transactionId: 'ledger:income-1', invoiceId: issued.id, amount: 200_000 } as { projectId: string; transactionId: string; invoiceId: string; amount: number } | null)
      return <ProjectDocumentsWorkspace project={project} api={subject} session={session} route={route} onRouteChange={setRoute} recentPayment={recent} onDismissRecentPayment={() => setRecent(null)} />
    }
    render(<TestWorkspace />)
    fireEvent.click(within(await screen.findByRole('region', { name: 'Pemasukan baru tercatat' })).getByRole('button', { name: 'Buat kuitansi' }))
    const alert = (await screen.findByText('Pilihan pembayaran belum dapat dimuat.')).closest<HTMLElement>('[role="alert"]')!
    fireEvent.click(within(alert).getByRole('button', { name: 'Coba lagi' }))
    expect(await screen.findByRole('combobox', { name: 'Invoice tujuan' })).toHaveValue(issued.id)
    expect(screen.getByRole('checkbox')).toBeChecked()
  })

  it('starts a payment directly from the selected invoice', async () => {
    const record = vi.fn()
    render(<ProjectDocumentsWorkspace project={project} api={api()} session={session} route={{ tab: 'documents' }} onRouteChange={vi.fn()} onRecordPayment={record} />)
    const summary = await screen.findByRole('region', { name: 'Ringkasan pembayaran' })
    fireEvent.click(within(summary).getByRole('button', { name: `Catat pembayaran ${issued.number}` }))
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ invoice_id: issued.id, outstanding: 200_000 }))
  })

  it('issues after confirmation, then performs authoritative readback', async () => {
    const onNotice = vi.fn()
    const subject = api()
    render(<ProjectDocumentsWorkspace project={project} api={subject} session={session} route={{ tab: 'documents', document: draft.id }} onRouteChange={vi.fn()} onNotice={onNotice} />)
    expect(await screen.findByRole('button', { name: 'Terbitkan dokumen' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Terbitkan dokumen' }))
    fireEvent.click(within(screen.getByRole('alertdialog', { name: 'Terbitkan dokumen?' })).getByRole('button', { name: 'Terbitkan' }))
    await waitFor(() => expect(subject.issueDocument).toHaveBeenCalledWith(draft.id, 1))
    await waitFor(() => expect(subject.getDocument).toHaveBeenCalledWith(draft.id))
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith(expect.stringContaining('dibaca kembali'), 'success'))
  })

  it('keeps a confirmed write successful when payment-summary refresh fails', async () => {
    const onNotice = vi.fn()
    const summary = vi.fn()
      .mockResolvedValueOnce(paymentSummary)
      .mockRejectedValueOnce(new Error('summary offline'))
    const subject = api({ getPaymentSummary: summary })
    render(<ProjectDocumentsWorkspace project={project} api={subject} session={session} route={{ tab: 'documents', document: draft.id }} onRouteChange={vi.fn()} onNotice={onNotice} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Terbitkan dokumen' }))
    fireEvent.click(within(screen.getByRole('alertdialog', { name: 'Terbitkan dokumen?' })).getByRole('button', { name: 'Terbitkan' }))
    await waitFor(() => expect(subject.issueDocument).toHaveBeenCalledWith(draft.id, 1))
    await waitFor(() => expect(subject.getDocument).toHaveBeenCalledWith(draft.id))
    expect(screen.queryByRole('alert')).toBeNull()
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith(expect.stringContaining('Perubahan dokumen sudah dikonfirmasi'), expect.anything()))
  })

  it('handles issued download, void with reason, and revision', async () => {
    const createObjectURL = vi.fn(() => 'blob:pdf')
    const revokeObjectURL = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL })
    const subject = api({ getDocument: vi.fn(async () => issued) })
    const onNotice = vi.fn()
    render(<ProjectDocumentsWorkspace project={project} api={subject} session={session} route={{ tab: 'documents', document: issued.id }} onRouteChange={vi.fn()} onNotice={onNotice} />)
    expect(await screen.findByText('INV/HW/2026/000001')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Unduh PDF' }))
    await waitFor(() => expect(subject.downloadDocument).toHaveBeenCalledWith(issued.id))
    expect(onNotice).toHaveBeenCalledWith('Unduhan PDF disiapkan.', 'success')
    fireEvent.click(screen.getByRole('button', { name: 'Buat revisi' }))
    fireEvent.click(within(screen.getByRole('alertdialog', { name: 'Buat revisi?' })).getByRole('button', { name: 'Buat revisi' }))
    await waitFor(() => expect(subject.reviseDocument).toHaveBeenCalledWith(issued.id, 2))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())

    fireEvent.click(screen.getByRole('button', { name: 'Batalkan dokumen' }))
    const dialog = screen.getByRole('dialog', { name: 'Batalkan dokumen' })
    fireEvent.change(within(dialog).getByLabelText('Alasan pembatalan'), { target: { value: 'Nilai tagihan keliru' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Konfirmasi pembatalan' }))
    await waitFor(() => expect(subject.voidDocument).toHaveBeenCalledWith(issued.id, 'Nilai tagihan keliru', 2))
  })

  it('shows write-disabled, stale conflict, and uncertain retry states without inventing success', async () => {
    const disabled = { ...session, capabilities: { ...session.capabilities, documentWrites: false } }
    const subject = api()
    const { rerender } = render(<ProjectDocumentsWorkspace project={project} api={subject} session={disabled} route={{ tab: 'documents', document: draft.id }} onRouteChange={vi.fn()} />)
    expect(await screen.findByText('Perubahan dokumen belum diaktifkan.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Terbitkan dokumen' })).toBeDisabled()

    const staleCommand = { idempotencyKey: 'idem-key-1234567890', payload: {}, submit: vi.fn(async () => { throw Object.assign(new Error('versi berubah'), { stale: true }) }) }
    const staleApi = api({ issueDocument: vi.fn(() => staleCommand) })
    rerender(<ProjectDocumentsWorkspace project={project} api={staleApi} session={session} route={{ tab: 'documents', document: draft.id }} onRouteChange={vi.fn()} />)
    await screen.findByRole('button', { name: 'Terbitkan dokumen' })
    fireEvent.click(screen.getByRole('button', { name: 'Terbitkan dokumen' }))
    fireEvent.click(within(screen.getByRole('alertdialog', { name: 'Terbitkan dokumen?' })).getByRole('button', { name: 'Terbitkan' }))
    await within(screen.getByRole('alertdialog')).findByRole('alert')
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Batal' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Data berubah di server')
    expect(staleApi.getDocument).toHaveBeenCalledWith(draft.id)

    const uncertainCommand = { idempotencyKey: 'idem-key-1234567890', payload: {}, submit: vi.fn(async () => { throw Object.assign(new Error('belum pasti'), { uncertain: true, retryable: true }) }) }
    const uncertainApi = api({ issueDocument: vi.fn(() => uncertainCommand) })
    rerender(<ProjectDocumentsWorkspace project={project} api={uncertainApi} session={session} route={{ tab: 'documents', document: draft.id }} onRouteChange={vi.fn()} />)
    await screen.findByRole('button', { name: 'Terbitkan dokumen' })
    fireEvent.click(screen.getByRole('button', { name: 'Terbitkan dokumen' }))
    fireEvent.click(within(screen.getByRole('alertdialog', { name: 'Terbitkan dokumen?' })).getByRole('button', { name: 'Terbitkan' }))
    await within(screen.getByRole('alertdialog')).findByRole('alert')
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Batal' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('belum pasti')
    fireEvent.click(screen.getByRole('button', { name: 'Ulangi permintaan yang sama' }))
    await waitFor(() => expect(uncertainCommand.submit).toHaveBeenCalledTimes(2))
  })
})
