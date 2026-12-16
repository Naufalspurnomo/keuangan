import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

import { isFinanceWorkspace, linkLocalProjectPayment, seedFinanceWorkspace, updateProject } from './financeWorkspace'
import { createLocalProjectDocumentApis, localTransactionHasReceipt } from './localProjectDocumentApi'
import { createEmptyDocumentDraft } from './projectDocuments'
import { LocalProjectPresensiPanel, localProjectInput, localProjectRecord, localProjectTransactionContext, localStatusProjectInput } from './localProjectParity'

describe('local Project production parity adapters', () => {
  it('issues unique numbers for two existing invoice drafts', async () => {
    const workspace = seedFinanceWorkspace()
    const { documentApi, session } = createLocalProjectDocumentApis(() => workspace)
    const draft = createEmptyDocumentDraft(workspace.projects[0].id, 'invoice', '2026-11-01')
    draft.lines[0] = { ...draft.lines[0], description: 'Termin', unit_price: 1000 }
    const first = await documentApi.createDocument(draft).submit(session)
    const second = await documentApi.createDocument(draft).submit(session)
    const a = await documentApi.issueDocument(first.id, first.lock_version).submit(session)
    const b = await documentApi.issueDocument(second.id, second.lock_version).submit(session)
    expect(a.number).not.toBe(b.number)
  })
  it('accounts for one payment allocated to two invoices once', async () => {
    let workspace = seedFinanceWorkspace()
    const source = workspace.transactions.find((row) => row.direction === 'income' && row.project_id)!
    const projectId = source.project_id!
    workspace = { ...workspace, transactions: [{ ...source, amount: 150 }] }
    const { documentApi, session } = createLocalProjectDocumentApis(() => workspace)
    const createInvoice = async (amount: number) => {
      const draft = createEmptyDocumentDraft(projectId, 'invoice', '2026-11-01')
      draft.lines[0] = { ...draft.lines[0], description: 'Termin', unit_price: amount }
      const saved = await documentApi.createDocument(draft).submit(session)
      return documentApi.issueDocument(saved.id, saved.lock_version).submit(session)
    }
    const first = await createInvoice(80)
    const second = await createInvoice(70)
    workspace = linkLocalProjectPayment(workspace, source.id, first.id, 80)
    workspace = linkLocalProjectPayment(workspace, source.id, second.id, 70)
    const summary = await documentApi.getPaymentSummary(projectId)
    expect(summary.paid_total).toBe(150)
    expect(summary.unapplied_total).toBe(0)
    expect(summary.invoices).toEqual(expect.arrayContaining([expect.objectContaining({ invoice_id: first.id, outstanding: 0 }), expect.objectContaining({ invoice_id: second.id, outstanding: 0 })]))
    expect(summary.local_review_needed).toBe(false)
    const draft = createEmptyDocumentDraft(projectId, 'receipt', '2026-11-02')
    draft.applies_to_invoice_id = first.id
    draft.allocations = [{ source_key: source.id, transaction_id: source.id, amount: 81 }]
    await expect(documentApi.createDocument(draft).submit(session)).rejects.toThrow('melebihi pembayaran yang dialokasikan')
    draft.allocations[0].amount = 80
    const receipt = await documentApi.createDocument(draft).submit(session)
    await documentApi.issueDocument(receipt.id, receipt.lock_version).submit(session)
    const options = await documentApi.getReceiptOptions(projectId)
    expect(options.transactions[0].invoice_available_amounts).toEqual({ [first.id]: 0, [second.id]: 70 })
  })
  beforeEach(() => localStorage.clear())

  it('round-trips the complete production Project form without losing local fields', () => {
    const source = {
      ...seedFinanceWorkspace().projects[0],
      client_company: 'PT Klien',
      referral_name: 'Pak Adit',
      client_address: 'Surabaya',
      client_contact: '0812000000',
    }
    const record = localProjectRecord(source)
    expect(record).toMatchObject({ wallet: 'CV HB(101)', company: 'HOLLA', client_name: source.client, client_company: 'PT Klien', referral_name: 'Pak Adit' })
    expect(localProjectInput(record, source)).toMatchObject({
      company: 'Holla',
      client: source.client,
      client_company: 'PT Klien',
      referral_name: 'Pak Adit',
      client_address: 'Surabaya',
      client_contact: '0812000000',
      contract_value: source.contract_value,
    })
  })

  it('preserves the referral and historic client company when a demo project changes status', () => {
    const workspace = seedFinanceWorkspace()
    const project = { ...workspace.projects[0], client_company: 'PT Lama', referral_name: 'Pak Adit' }
    const withSource = { ...workspace, projects: workspace.projects.map((item) => item.id === project.id ? project : item) }
    const updated = updateProject(withSource, project.id, localStatusProjectInput(project, 'active', null))
    expect(updated.projects.find((item) => item.id === project.id)).toMatchObject({ client_company: 'PT Lama', referral_name: 'Pak Adit' })
    expect(isFinanceWorkspace(JSON.parse(JSON.stringify(updated)))).toBe(true)
  })

  it('adds authoritative canonical transaction context for local projects', () => {
    const project = seedFinanceWorkspace().projects.find((item) => item.company === 'Texturin Bali')!
    expect(localProjectTransactionContext(project).write_mapping).toEqual({
      wallet: 'TX BALI(087)',
      company: 'TEXTURIN-Bali',
      project: project.id,
    })
  })

  it('renders the production attendance layout with isolated example records', async () => {
    const request = vi.fn()
    vi.stubGlobal('fetch', request)
    const project = seedFinanceWorkspace().projects[0]
    render(<LocalProjectPresensiPanel project={project} />)
    expect(await screen.findByText('Data contoh lokal')).toBeInTheDocument()
    expect(screen.getByLabelText('Cari presensi')).toBeInTheDocument()
    expect(screen.getByText('Tim sore')).toBeInTheDocument()
    expect(screen.getAllByText(project.name).length).toBeGreaterThan(0)
    expect(request).not.toHaveBeenCalled()
    cleanup()
    vi.unstubAllGlobals()
  })

  it('prepares a persistent local Sales Order draft for the Quotation & Invoice flow', async () => {
    const workspace = seedFinanceWorkspace()
    const project = workspace.projects[0]
    const { documentApi, session } = createLocalProjectDocumentApis(() => workspace)

    const first = await documentApi.listDocuments(project.id)
    const second = await documentApi.listDocuments(project.id)

    expect(session.capabilities).toMatchObject({ projectWrites: true, documentWrites: true })
    expect(first.documents).toHaveLength(1)
    expect(first.documents[0]).toMatchObject({ project_id: project.id, type: 'sales_order', status: 'draft' })
    expect(second.documents.map((item) => item.id)).toEqual(first.documents.map((item) => item.id))
  })

  it('downloads a readable local PDF containing the saved document details', async () => {
    const workspace = seedFinanceWorkspace()
    const project = workspace.projects[0]
    const { documentApi } = createLocalProjectDocumentApis(() => workspace)
    const { documents } = await documentApi.listDocuments(project.id)
    const blob = await documentApi.downloadDocument(documents[0].id)
    const contents = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(reader.error)
      reader.readAsText(blob)
    })
    expect(blob.type).toBe('application/pdf')
    expect(contents).toContain('%PDF-')
    expect(contents).toContain('%%EOF')
    expect(contents).toContain(project.name)
    expect(contents).toContain('PRATINJAU LOKAL')
  })

  it('includes invoice due date, payment terms and tax and discount details in its preview', async () => {
    const workspace = seedFinanceWorkspace()
    const { documentApi, session } = createLocalProjectDocumentApis(() => workspace)
    const draft = createEmptyDocumentDraft(workspace.projects[0].id, 'invoice', '2026-11-01')
    draft.lines[0] = { ...draft.lines[0], description: 'Pekerjaan', unit_price: 1_000_000 }
    draft.due_date = '2026-11-20'
    draft.payment_terms = 'Bayar melalui transfer'
    draft.discount_mode = 'percent'; draft.discount_value = '10'; draft.tax_percent = '11'
    const saved = await documentApi.createDocument(draft).submit(session)
    const blob = await documentApi.downloadDocument(saved.id)
    const text = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error); reader.readAsText(blob) })
    expect(text).toContain('2026-11-20')
    expect(text).toContain('Bayar melalui transfer')
    expect(text).toContain('Diskon')
    expect(text).toContain('Pajak')
  })

  it('counts existing income before a receipt and reserves receipt allocations locally', async () => {
    const workspace = seedFinanceWorkspace()
    const income = workspace.transactions.find((row) => row.direction === 'income' && row.project_id)!
    const projectId = income.project_id!
    workspace.transactions = workspace.transactions.filter((row) => row.project_id !== projectId || row.direction !== 'income' || row.id === income.id)
    const { documentApi, session } = createLocalProjectDocumentApis(() => workspace)
    const initial = await documentApi.getPaymentSummary(projectId)
    expect(initial.paid_total).toBe(income.amount)
    expect(initial.contract_total).toBeNull()

    const invoiceDraft = createEmptyDocumentDraft(projectId, 'invoice', '2026-11-01')
    invoiceDraft.lines[0] = { ...invoiceDraft.lines[0], description: 'Pekerjaan', unit_price: income.amount }
    const invoice = await documentApi.createDocument(invoiceDraft).submit(session)
    await documentApi.issueDocument(invoice.id, invoice.lock_version).submit(session)
    expect((await documentApi.getPaymentSummary(projectId)).invoices[0].paid_total).toBe(0)

    const receiptDraft = createEmptyDocumentDraft(projectId, 'receipt', '2026-11-02')
    receiptDraft.allocations = [{ source_key: income.id, transaction_id: income.id, amount: income.amount }]
    const receipt = await documentApi.createDocument(receiptDraft).submit(session)
    expect((await documentApi.getReceiptOptions(projectId)).transactions.some((row) => row.source_key === income.id)).toBe(false)
    expect((await documentApi.getPaymentSummary(projectId)).paid_total).toBe(income.amount)
    await documentApi.issueDocument(receipt.id, receipt.lock_version).submit(session)
    const key = 'hollawall-finance-local-project-documents-v1'
    const historical = JSON.parse(localStorage.getItem(key)!)
    historical.documents.find((item: { id: string }) => item.id === receipt.id).applies_to_invoice_id = invoice.id
    localStorage.setItem(key, JSON.stringify(historical))
    const summary = await documentApi.getPaymentSummary(projectId)
    expect(summary.paid_total).toBe(income.amount)
    expect(summary.invoices[0].payment_status).toBe('PAID')
  })

  it('counts project income without receipts, caps invoices, and excludes admin fees and other projects', async () => {
    const workspace = seedFinanceWorkspace()
    const projectId = workspace.projects[0].id
    const source = workspace.transactions.find((row) => row.direction === 'income')!
    workspace.transactions = []
    const { documentApi, session } = createLocalProjectDocumentApis(() => workspace)
    const draft = createEmptyDocumentDraft(projectId, 'invoice', '2026-11-01')
    draft.lines[0] = { ...draft.lines[0], description: 'Pekerjaan', unit_price: 100 }
    const invoice = await documentApi.createDocument(draft).submit(session)
    await documentApi.issueDocument(invoice.id, invoice.lock_version).submit(session)
    workspace.transactions = [
      { ...source, id: 'linked', project_id: projectId, amount: 150, admin_fee: 25, contract_payment: { invoice_id: invoice.id } },
      { ...source, id: 'unlinked', project_id: projectId, amount: 40, contract_payment: { invoice_id: null } },
      { ...source, id: 'other', project_id: projectId, amount: 500 },
      { ...source, id: 'different-project', project_id: 'other-project', amount: 900, contract_payment: { invoice_id: invoice.id } },
    ] as typeof workspace.transactions

    const summary = await documentApi.getPaymentSummary(projectId)
    expect(summary.paid_total).toBe(690)
    expect(summary.invoices[0]).toMatchObject({ paid_total: 100, outstanding: 0, payment_status: 'PAID' })
    expect(summary.unapplied_total).toBe(590)
    expect((await documentApi.getReceiptOptions(projectId)).transactions.map((row) => row.transaction_id)).toContain('linked')
  })

  it('does not count an issued receipt twice for marked payments, including payments without an invoice link', async () => {
    const workspace = seedFinanceWorkspace()
    const projectId = workspace.projects[0].id
    const source = workspace.transactions.find((row) => row.direction === 'income')!
    workspace.transactions = []
    const { documentApi, session } = createLocalProjectDocumentApis(() => workspace)
    const draft = createEmptyDocumentDraft(projectId, 'invoice', '2026-11-01')
    draft.lines[0] = { ...draft.lines[0], description: 'Pekerjaan', unit_price: 200 }
    const invoice = await documentApi.createDocument(draft).submit(session)
    await documentApi.issueDocument(invoice.id, invoice.lock_version).submit(session)
    workspace.transactions = [
      { ...source, id: 'linked', project_id: projectId, amount: 80, contract_payment: { invoice_id: invoice.id } },
      { ...source, id: 'unlinked', project_id: projectId, amount: 70, contract_payment: { invoice_id: invoice.id, invoice_amount: 70 } },
    ] as typeof workspace.transactions
    const receipt = createEmptyDocumentDraft(projectId, 'receipt', '2026-11-02')
    receipt.applies_to_invoice_id = invoice.id
    receipt.allocations = [
      { source_key: 'linked', transaction_id: 'linked', amount: 80 },
      { source_key: 'unlinked', transaction_id: 'unlinked', amount: 50 },
    ]
    const saved = await documentApi.createDocument(receipt).submit(session)
    await documentApi.issueDocument(saved.id, saved.lock_version).submit(session)

    const summary = await documentApi.getPaymentSummary(projectId)
    expect(summary.paid_total).toBe(150)
    expect(summary.invoices[0]).toMatchObject({ paid_total: 150, outstanding: 50 })
    expect(summary.unapplied_total).toBe(0)
    expect((await documentApi.getReceiptOptions(projectId)).transactions).toContainEqual(expect.objectContaining({ transaction_id: 'unlinked', available_amount: 20 }))
    const extra = createEmptyDocumentDraft(projectId, 'receipt', '2026-11-03')
    extra.applies_to_invoice_id = invoice.id
    extra.allocations = [{ source_key: 'unlinked', transaction_id: 'unlinked', amount: 20 }]
    const extraSaved = await documentApi.createDocument(extra).submit(session)
    await documentApi.issueDocument(extraSaved.id, extraSaved.lock_version).submit(session)
    expect(await documentApi.getPaymentSummary(projectId)).toMatchObject({ paid_total: 150, unapplied_total: 0, invoices: [{ paid_total: 150 }] })
  })

  it('caps legacy receipts at existing income and ignores orphan and cross-project allocations', async () => {
    const workspace = seedFinanceWorkspace()
    const projectId = workspace.projects[0].id
    const source = workspace.transactions.find((row) => row.direction === 'income')!
    workspace.transactions = [
      { ...source, id: 'legacy', project_id: projectId, amount: 100 },
      { ...source, id: 'other-income', project_id: projectId, amount: 300 },
      { ...source, id: 'foreign', project_id: 'other-project', amount: 500 },
    ]
    const { documentApi, session } = createLocalProjectDocumentApis(() => workspace)
    const draft = createEmptyDocumentDraft(projectId, 'invoice', '2026-11-01')
    draft.lines[0] = { ...draft.lines[0], description: 'Pekerjaan', unit_price: 80 }
    const invoice = await documentApi.createDocument(draft).submit(session)
    await documentApi.issueDocument(invoice.id, invoice.lock_version).submit(session)
    const issueReceipt = async (allocations: typeof draft.allocations) => {
      const receipt = createEmptyDocumentDraft(projectId, 'receipt', '2026-11-02')
      receipt.allocations = allocations
      const saved = await documentApi.createDocument(receipt).submit(session)
      await documentApi.issueDocument(saved.id, saved.lock_version).submit(session)
      const key = 'hollawall-finance-local-project-documents-v1'
      const historical = JSON.parse(localStorage.getItem(key)!)
      historical.documents.find((item: { id: string }) => item.id === saved.id).applies_to_invoice_id = invoice.id
      localStorage.setItem(key, JSON.stringify(historical))
    }
    await issueReceipt([{ source_key: 'legacy', transaction_id: 'legacy', amount: 40 }])
    expect((await documentApi.getPaymentSummary(projectId))).toMatchObject({ paid_total: 400, unapplied_total: 360, invoices: [{ paid_total: 40 }] })
    await expect(issueReceipt([{ source_key: 'legacy', transaction_id: 'legacy', amount: 90 }])).rejects.toThrow('Nominal kuitansi melebihi pembayaran yang tersedia')
    const key = 'hollawall-finance-local-project-documents-v1'
    const historical = JSON.parse(localStorage.getItem(key)!)
    const issuedReceipt = historical.documents.find((item: { type: string }) => item.type === 'receipt')
    historical.documents.push({ ...issuedReceipt, id: 'historic-invalid', allocations: [
      { source_key: 'legacy', transaction_id: 'legacy', amount: 90 },
      { source_key: 'missing', transaction_id: 'missing', amount: 200 },
      { source_key: 'foreign', transaction_id: 'foreign', amount: 500 },
    ] })
    localStorage.setItem(key, JSON.stringify(historical))
    const summary = await documentApi.getPaymentSummary(projectId)
    expect(summary).toMatchObject({ paid_total: 400, unapplied_total: 320, invoices: [{ paid_total: 80, outstanding: 0 }] })
    expect(summary.local_review_needed).toBe(true)
    expect(workspace.transactions.find((row) => row.id === 'other-income')?.amount).toBe(300)
  })

  it('detects draft or issued receipt allocations only in the same project and ignores void receipts', async () => {
    const workspace = seedFinanceWorkspace()
    const { documentApi, session } = createLocalProjectDocumentApis(() => workspace)
    const income = workspace.transactions.find((row) => row.direction === 'income' && row.project_id)!
    const incomeProject = income.project_id!
    const foreignReceipt = createEmptyDocumentDraft('other-project', 'receipt', '2026-11-02')
    foreignReceipt.allocations = [{ source_key: income.id, transaction_id: income.id, amount: income.amount }]
    await expect(documentApi.createDocument(foreignReceipt).submit(session)).rejects.toThrow('Transaksi kuitansi tidak ditemukan')
    expect((await documentApi.getReceiptOptions(incomeProject)).transactions).toContainEqual(expect.objectContaining({ transaction_id: income.id, available_amount: income.amount }))
    const receipt = createEmptyDocumentDraft(incomeProject, 'receipt', '2026-11-02')
    receipt.allocations = [{ source_key: income.id, transaction_id: income.id, amount: income.amount }]
    const saved = await documentApi.createDocument(receipt).submit(session)
    expect(localTransactionHasReceipt(incomeProject, income.id)).toBe(true)
    expect(localTransactionHasReceipt('other-project', income.id)).toBe(false)
    await documentApi.issueDocument(saved.id, saved.lock_version).submit(session)
    expect(localTransactionHasReceipt(incomeProject, income.id)).toBe(true)
    await documentApi.voidDocument(saved.id, 'Batal', saved.lock_version + 1).submit(session)
    expect(localTransactionHasReceipt(incomeProject, income.id)).toBe(false)
  })

  it('releases a payment when its receipt draft is cancelled', async () => {
    const workspace = seedFinanceWorkspace()
    const income = workspace.transactions.find((row) => row.direction === 'income' && row.project_id)!
    const { documentApi, session } = createLocalProjectDocumentApis(() => workspace)
    const draft = createEmptyDocumentDraft(income.project_id!, 'receipt', '2026-11-02')
    draft.allocations = [{ source_key: income.id, transaction_id: income.id, amount: income.amount }]
    const saved = await documentApi.createDocument(draft).submit(session)
    expect(localTransactionHasReceipt(income.project_id!, income.id)).toBe(true)
    await documentApi.voidDocument(saved.id, 'Draf dibatalkan', saved.lock_version).submit(session)
    expect(localTransactionHasReceipt(income.project_id!, income.id)).toBe(false)
    expect((await documentApi.getReceiptOptions(income.project_id!)).transactions).toContainEqual(expect.objectContaining({ transaction_id: income.id, available_amount: income.amount }))
  })

  it('stores expense review separately for each local project', async () => {
    const workspace = seedFinanceWorkspace()
    const { documentApi, session } = createLocalProjectDocumentApis(() => workspace)
    const projectId = workspace.projects[0].id
    const source = { amount: 1000, date: '2026-11-01', description: 'Bahan', category: null }
    await documentApi.classifyExpense(projectId, 'local-expense', 'project_cost', source).submit(session)
    expect(await documentApi.listExpenseClassifications(projectId)).toMatchObject([{ source_key: 'local-expense', classification: 'project_cost', ...source }])
    expect(await documentApi.listExpenseClassifications('other-project')).toEqual([])
  })
})
