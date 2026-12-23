import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useState, type ComponentProps } from 'react'

import ProjectDocumentsWorkspace from './ProjectDocumentsWorkspace'
import { createEmptyDocumentDraft, createEmptyProjectDraft, type ProjectDocumentRecord, type ProjectDocumentRoute, type ProjectRecord } from './projectDocuments'
import type { ProjectDocumentApi, ProjectDocumentSession } from './projectDocumentApi'
import type { ProjectQuotation } from './projectDocuments'
import type { ProjectQuotationApi } from './projectQuotationApi'
import { calculateInstallmentSchedule } from './commercialFlow'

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

const quotation: ProjectQuotation = {
  id: '55555555-5555-4555-8555-555555555555', project_id: project.id, version: 1, canva_url: '', amount: 1_000_000, status: 'sent', channel: 'whatsapp', negotiation_notes: null,
  template_key: 'hollawall', recipient_name: 'Ibu Contoh', recipient_company: 'PT Marvell', recipient_address: '', recipient_contact: '', project_name: project.name, subject: 'Penawaran lobby', valid_until: null, project_image_url: null,
  lines: [{ id: 'line-1', description: 'Mural', quantity: '1', unit: 'paket', unit_price: 1_000_000, discount_percent: '0', pricing_mode: 'legacy_generic' }],
  discount_mode: 'none', discount_value: '0', tax_percent: '0', deposit_percent: 40, payment_terms: '', content_notes: '', accepted_snapshot: null, installment_schedule: [],
  sent_at: '2026-11-03T10:00:00Z', decided_at: null, sales_order_id: null, created_at: '2026-11-03T10:00:00Z', updated_at: '2026-11-03T10:00:00Z', lock_version: 3,
}

function quotationApi(items: ProjectQuotation[] = [], overrides: Partial<ProjectQuotationApi> = {}): ProjectQuotationApi {
  return {
    list: vi.fn(async () => items), create: vi.fn(async () => quotation), saveDraft: vi.fn(async () => quotation), revise: vi.fn(async () => quotation), transition: vi.fn(async () => quotation),
    deal: vi.fn(async () => ({ quotation: { ...quotation, status: 'accepted' as const }, sales_order_id: draft.id, dp_invoice_id: issued.id, installment_schedule: [] })),
    download: vi.fn(async () => new Blob(['%PDF-'])), ...overrides,
  }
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

/** Keeps the route like the app does, so moving between list, form and document is real. */
function Harness({ start = {}, api: subject, quotations = quotationApi(), ...props }: { start?: Partial<ProjectDocumentRoute>; api: ProjectDocumentApi; quotations?: ProjectQuotationApi } & Partial<ComponentProps<typeof ProjectDocumentsWorkspace>>) {
  const [route, setRoute] = useState<ProjectDocumentRoute>({ tab: 'documents', projectId: project.id, ...start })
  return <ProjectDocumentsWorkspace project={project} session={session} {...props} api={subject} quotationApi={quotations} route={route} onRouteChange={setRoute} />
}
const button = (name: string | RegExp) => screen.findByRole('button', { name })
const click = async (name: string | RegExp) => fireEvent.click(await button(name))
const section = (name: string) => screen.findByRole('region', { name })
const failing = (error: Error) => ({ idempotencyKey: 'idem-key-1234567890', payload: {}, submit: vi.fn(async () => { throw error }) })

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('ProjectDocumentsWorkspace', () => {
  it('starts an empty project with one step: a quotation', async () => {
    const empty = api({ listDocuments: vi.fn(async () => ({ documents: [draft], capabilities: session.capabilities })), getPaymentSummary: vi.fn(async () => ({ ...paymentSummary, contract_total: null, invoiced_total: 0, paid_total: 0, invoices: [] })) })
    const quotations = quotationApi()
    render(<Harness api={empty} quotations={quotations} />)
    await click('Buat quotation')
    expect(screen.queryByRole('region', { name: 'Sales Order' })).toBeNull()
    fireEvent.change(screen.getByLabelText('Deskripsi item 1'), { target: { value: 'Mural lobby' } })
    fireEvent.change(screen.getByLabelText('Jumlah item 1'), { target: { value: '10' } })
    fireEvent.change(screen.getByLabelText('Harga item 1'), { target: { value: '650000' } })
    expect(screen.getByRole('article')).toHaveTextContent('Down Payment 30%Rp 1.950.000')
    await click('Simpan')
    await waitFor(() => expect(quotations.create).toHaveBeenCalledWith(project.id, expect.objectContaining({ amount: 6_500_000, recipient_name: 'PT Marvell', subject: 'Penawaran Lobby Marvell', deposit_percent: 30 }), session, expect.any(String)))
    expect(await section('Quotation')).toBeInTheDocument()
  })

  it('moves a draft quotation to sent, and edits it in place', async () => {
    const quotations = quotationApi([{ ...quotation, status: 'draft' }])
    render(<Harness api={api()} quotations={quotations} />)
    await click('Sudah dikirim')
    await waitFor(() => expect(quotations.transition).toHaveBeenCalledWith(expect.objectContaining({ id: quotation.id }), 'sent', '', session))
    await click('Edit Quotation v1')
    fireEvent.change(screen.getByLabelText('Harga item 1'), { target: { value: '1200000' } })
    await click('Simpan')
    await waitFor(() => expect(quotations.saveDraft).toHaveBeenCalledWith(expect.objectContaining({ id: quotation.id }), expect.objectContaining({ amount: 1_200_000 }), session))
  })

  it('turns a sent quotation into a deal and issues the Sales Order itself', async () => {
    const subject = api()
    const quotations = quotationApi([quotation])
    const onNotice = vi.fn()
    render(<Harness api={subject} quotations={quotations} onNotice={onNotice} />)
    await click('Deal')
    const dialog = screen.getByRole('dialog', { name: 'Deal' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tambah' }))
    expect(within(dialog).getAllByRole('listitem').map((row) => row.textContent)).toEqual(['DP 40%Rp 400.000', 'Termin 2Rp 300.000', 'PelunasanRp 300.000'].map((text) => text.replace(/Rp /, 'Rp\u00a0')))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Deal' }))
    await waitFor(() => expect(quotations.deal).toHaveBeenCalledWith(expect.objectContaining({ id: quotation.id }), { sales_order_id: draft.id, sales_order_version: 1, dp_percent: 40, remaining_installments: 2 }, session))
    await waitFor(() => expect(subject.issueDocument).toHaveBeenCalledWith(draft.id, 1))
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith('Deal. Sales Order terbit, invoice DP siap.', 'success'))
  })

  it('asks why a quotation was rejected', async () => {
    const quotations = quotationApi([quotation])
    render(<Harness api={api()} quotations={quotations} />)
    await click('Tolak Quotation v1')
    const dialog = screen.getByRole('dialog', { name: 'Quotation ditolak?' })
    expect(within(dialog).getByRole('button', { name: 'Tandai ditolak' })).toBeDisabled()
    fireEvent.change(within(dialog).getByLabelText('Alasan'), { target: { value: 'Harga' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tandai ditolak' }))
    await waitFor(() => expect(quotations.transition).toHaveBeenCalledWith(expect.objectContaining({ id: quotation.id }), 'rejected', 'Harga', session))
  })

  it('offers no PDF for an old Canva-only quotation', async () => {
    render(<Harness api={api()} quotations={quotationApi([{ ...quotation, lines: [], canva_url: 'https://canva.com/x' }])} />)
    expect(await screen.findByRole('link', { name: 'Buka desain Quotation v1' })).toHaveAttribute('href', 'https://canva.com/x')
    expect(screen.queryByRole('button', { name: 'PDF Quotation v1' })).toBeNull()
  })

  it('shows what is billed, paid and left, and starts a payment from the invoice', async () => {
    const onRecordPayment = vi.fn()
    render(<Harness api={api()} onRecordPayment={onRecordPayment} />)
    const money = await section('Ringkasan pembayaran')
    expect(money).toHaveTextContent('Nilai dealRp 1.000.000DitagihRp 400.000DibayarRp 200.000SisaRp 800.000')
    const row = screen.getByRole('listitem', { name: issued.number! })
    expect(row).toHaveTextContent('DP · Sisa Rp 200.000Lewat tempo')
    fireEvent.click(within(row).getByRole('button', { name: 'Catat bayar' }))
    expect(onRecordPayment).toHaveBeenCalledWith(expect.objectContaining({ invoice_id: issued.id, outstanding: 200_000 }))
  })

  it('prefills the next instalment from the agreed schedule', async () => {
    const accepted = { ...quotation, status: 'accepted' as const, sales_order_id: draft.id, dp_invoice_id: issued.id, installment_schedule: calculateInstallmentSchedule(1_000_000, 40, 2) }
    const dp = { ...issued, totals: { ...issued.totals, total: 400_000 } }
    render(<Harness quotations={quotationApi([accepted])} api={api({ listDocuments: vi.fn(async () => ({ documents: [{ ...draft, status: 'issued' as const }, dp], capabilities: session.capabilities })) })} />)
    expect(await screen.findByRole('listitem', { name: 'Pelunasan' })).toHaveTextContent('Belum ditagih')
    await click('Tagih Termin 2')
    expect(await screen.findByLabelText('Deskripsi item 1')).toHaveValue('Termin 2 Lobby Marvell')
    expect(screen.getByLabelText('Nominal item 1')).toHaveValue('Rp 300.000')
  })

  it('opens a prefilled receipt right after a payment is recorded', async () => {
    const subject = api()
    const onDismiss = vi.fn()
    render(<Harness api={subject} recentPayment={{ projectId: project.id, transactionId: 'ledger:income-1', invoiceId: issued.id, amount: 200_000 }} onDismissRecentPayment={onDismiss} />)
    expect(await screen.findByRole('checkbox')).toBeChecked()
    expect(onDismiss).toHaveBeenCalled()
    expect(screen.getByRole('combobox', { name: 'Invoice' })).toHaveValue(issued.id)
    await click('Simpan draf')
    await waitFor(() => expect(subject.createDocument).toHaveBeenCalledWith(expect.objectContaining({ applies_to_invoice_id: issued.id, allocations: [expect.objectContaining({ source_key: 'ledger:income-1', amount: 200_000 })] })))
  })

  it('connects income that no invoice claims yet', async () => {
    render(<Harness api={api({ getPaymentSummary: vi.fn(async () => ({ ...paymentSummary, unapplied_total: 200_000 })) })} />)
    await click('Hubungkan')
    expect(await screen.findByRole('combobox', { name: 'Invoice' })).toHaveValue(issued.id)
    expect(screen.getByRole('checkbox')).toBeChecked()
  })

  it('saves and issues a draft with the version the save returned, and keeps the draft when issuing fails', async () => {
    const invoice = { ...issued, status: 'draft' as const, number: null, lock_version: 1, lines: [{ id: 'l', description: 'DP', quantity: '1', unit: 'termin', unit_price: 400_000, discount_percent: '0' }] }
    const issue = vi.fn(() => failing(new Error('Penerbitan gagal')))
    const subject = api({ getDocument: vi.fn(async () => invoice), updateDocument: vi.fn(() => ({ idempotencyKey: 'k', payload: {}, submit: vi.fn(async () => ({ ...invoice, lock_version: 2 })) })), issueDocument: issue })
    render(<Harness api={subject} start={{ document: invoice.id }} />)
    await click('Terbitkan')
    await waitFor(() => expect(issue).toHaveBeenCalledWith(invoice.id, 2))
    expect(await screen.findByRole('alert')).toHaveTextContent('Penerbitan gagal')
    expect(screen.getByRole('form', { name: 'Editor Invoice' })).toBeInTheDocument()
    expect(subject.createDocument).not.toHaveBeenCalled()
  })

  it('downloads, revises and cancels an issued invoice', async () => {
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:pdf') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    const subject = api({ getDocument: vi.fn(async () => issued) })
    render(<Harness api={subject} start={{ document: issued.id }} />)
    await click('PDF')
    await waitFor(() => expect(subject.downloadDocument).toHaveBeenCalledWith(issued.id))
    await waitFor(() => expect(screen.getByRole('button', { name: `Batalkan ${issued.number}` })).toBeEnabled())
    await click(`Batalkan ${issued.number}`)
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Alasan'), { target: { value: 'Salah nominal' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Batalkan' }))
    await waitFor(() => expect(subject.voidDocument).toHaveBeenCalledWith(issued.id, 'Salah nominal', 2))
    fireEvent.click(await screen.findByText(issued.number!))
    await click(`Revisi ${issued.number}`)
    await waitFor(() => expect(subject.reviseDocument).toHaveBeenCalledWith(issued.id, 2))
  })

  it('discards a draft, but not the one the deal made', async () => {
    const extra = { ...issued, id: '77777777-7777-4777-8777-777777777777', status: 'draft' as const, number: null, lock_version: 4 }
    const subject = api({ getDocument: vi.fn(async () => extra) })
    const { unmount } = render(<Harness api={subject} start={{ document: extra.id }} />)
    await click('Hapus draf')
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Hapus' }))
    await waitFor(() => expect(subject.voidDocument).toHaveBeenCalledWith(extra.id, 'Draf dihapus', 4))
    unmount()
    render(<Harness api={subject} start={{ document: extra.id }} quotations={quotationApi([{ ...quotation, status: 'accepted', dp_invoice_id: extra.id }])} />)
    await button('Terbitkan')
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Hapus draf' })).toBeNull())
  })

  it('repeats the same command when the outcome is uncertain', async () => {
    const uncertain = failing(Object.assign(new Error('Koneksi putus.'), { uncertain: true, retryable: true }))
    const quotations = quotationApi([{ ...quotation, status: 'accepted' }])
    const orderDraft = { ...draft, totals: { ...draft.totals, total: 1_000_000 } }
    const subject = api({ listDocuments: vi.fn(async () => ({ documents: [orderDraft], capabilities: session.capabilities })), issueDocument: vi.fn(() => uncertain) })
    render(<Harness api={subject} quotations={quotations} />)
    await click('Terbitkan')
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Terbitkan' }))
    await waitFor(() => expect(uncertain.submit).toHaveBeenCalledTimes(1))
    expect(await screen.findByText(/Belum pasti tersimpan/)).toBeInTheDocument()
    await click('Coba lagi')
    await waitFor(() => expect(uncertain.submit).toHaveBeenCalledTimes(2))
    expect(subject.issueDocument).toHaveBeenCalledTimes(1)
  })

  it('reads again after someone else changed the document', async () => {
    const subject = api({ getDocument: vi.fn(async () => issued), reviseDocument: vi.fn(() => failing(Object.assign(new Error('Data baru saja diubah.'), { stale: true }))) })
    render(<Harness api={subject} start={{ document: issued.id }} />)
    await click(`Revisi ${issued.number}`)
    expect(await screen.findByRole('alert')).toHaveTextContent('baru saja diubah')
    expect(subject.listDocuments).toHaveBeenCalledTimes(2)
  })

  it('hides every write when documents are read-only', async () => {
    render(<Harness api={api()} quotations={quotationApi([quotation])} session={{ ...session, capabilities: { ...session.capabilities, documentWrites: false } }} />)
    await screen.findByText(issued.number!)
    for (const name of [/^Buat/, /^Tolak/, /^Revisi/, /^Edit/, 'Deal', 'Terbitkan']) expect(screen.queryByRole('button', { name })).toBeNull()
  })

  it('names what could not be loaded and reads it again', async () => {
    const broken = api({ listDocuments: vi.fn(async () => { throw new Error('offline') }) })
    render(<Harness api={broken} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Dokumen belum bisa dimuat.')
    await click('Muat ulang')
    await waitFor(() => expect(broken.listDocuments).toHaveBeenCalledTimes(2))
  })

  it('warns when local payments and receipts disagree', async () => {
    render(<Harness api={api({ getPaymentSummary: vi.fn(async () => ({ ...paymentSummary, local_review_needed: true })) })} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('belum cocok')
  })

  it('ignores a slow answer for the previous project', async () => {
    const old = deferred<Awaited<ReturnType<ProjectDocumentApi['listDocuments']>>>()
    const next = { ...project, id: '88888888-8888-4888-8888-888888888888' }
    const subject = api({ listDocuments: vi.fn((id: string) => id === project.id ? old.promise : Promise.resolve({ documents: [], capabilities: session.capabilities })) })
    const view = (current: ProjectRecord) => <ProjectDocumentsWorkspace project={current} api={subject} quotationApi={quotations} session={session} route={{ tab: 'documents' }} onRouteChange={vi.fn()} />
    const quotations = quotationApi()
    const { rerender } = render(view(project))
    rerender(view(next))
    await section('Quotation')
    await act(async () => { old.resolve({ documents: [issued], capabilities: session.capabilities }); await old.promise })
    expect(screen.queryByText(issued.number!)).toBeNull()
  })
})
