import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ProjectCashSummary from './ProjectCashSummary'
import { NotificationProvider } from './Notifications'
import { projectProfitAndLoss, seedFinanceWorkspace, type FinanceTransaction } from './financeWorkspace'
import { ProjectDocumentApiError, type ProjectDocumentApi } from './projectDocumentApi'

afterEach(cleanup)

describe('Project cash summary', () => {
  it('does not show contract remainder when payment and cash snapshots disagree', async () => {
    const workspace = seedFinanceWorkspace()
    const project = workspace.projects[0]
    const template = workspace.transactions.find((row) => row.project_id === project.id)!
    const rows = [{ ...template, direction: 'income' as const, amount: 1000, admin_fee: 0 }]
    const refresh = vi.fn(async () => undefined)
    const api = { getPaymentSummary: vi.fn(async () => ({ contract_total: 2000, contract_outstanding: 500, paid_total: 1500, invoices: [] })), getIdealTargets: vi.fn(async () => ({ project_id: project.id, targets: { A: {}, B: {}, C: {} }, lock_version: 0 })) } as unknown as ProjectDocumentApi
    render(<ProjectCashSummary project={project} rows={rows} api={api} simulationStorage="shared" onRefresh={refresh} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Data pembayaran dan kas belum sinkron')
    expect(screen.queryByText('Sisa nilai kontrak')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Muat ulang data' }))
    expect(refresh).toHaveBeenCalledOnce()
  })
  it('explains when issued receipts no longer match project income', async () => {
    const project = seedFinanceWorkspace().projects[0]
    const api = { getPaymentSummary: vi.fn(async () => { throw new ProjectDocumentApiError('conflict', { code: 'project_payment_reconciliation_required', status: 409 }) }) } as unknown as ProjectDocumentApi
    const review = vi.fn()
    render(<ProjectCashSummary project={project} rows={[]} api={api} onReviewDocuments={review} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Transaksi pemasukan dan kuitansi tidak cocok')
    fireEvent.click(screen.getByRole('button', { name: 'Periksa dokumen' }))
    expect(review).toHaveBeenCalledOnce()
  })
  it('does not present an unreliable balance as final when legacy records need review', async () => {
    const project = seedFinanceWorkspace().projects[0]
    const api = { getPaymentSummary: vi.fn(async () => ({ contract_total: 100, contract_outstanding: 50, invoices: [], local_review_needed: true })) } as unknown as ProjectDocumentApi
    const onReviewDocuments = vi.fn()
    render(<ProjectCashSummary project={project} rows={[]} api={api} onReviewDocuments={onReviewDocuments} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Data kontrak atau pembayaran perlu diperiksa')
    expect(screen.getByText('Sisa nilai kontrak').parentElement).toHaveTextContent('Perlu ditinjau')
    fireEvent.click(screen.getByRole('button', { name: 'Periksa dokumen' }))
    expect(onReviewDocuments).toHaveBeenCalledOnce()
  })
  it('offers an action to fill a missing contract when navigation is available', async () => {
    const project = seedFinanceWorkspace().projects[0]
    const api = { getPaymentSummary: vi.fn(async () => ({ contract_total: null, contract_outstanding: null, invoices: [] })) } as unknown as ProjectDocumentApi
    const onOpenContract = vi.fn()
    render(<ProjectCashSummary project={project} rows={[]} api={api} onOpenContract={onOpenContract} />)
    const button = await screen.findByRole('button', { name: 'Isi nilai kontrak' })
    fireEvent.click(button)
    expect(onOpenContract).toHaveBeenCalledOnce()
    expect(screen.queryByRole('button', { name: 'Lihat kontrak' })).not.toBeInTheDocument()
    expect(screen.queryByText(/kuitansi yang diterbitkan/i)).not.toBeInTheDocument()
  })
  it('shows contract amounts and a single view action, including for a zero value', async () => {
    const project = seedFinanceWorkspace().projects[0]
    const api = { getPaymentSummary: vi.fn(async () => ({ contract_total: 0, contract_outstanding: 0, invoices: [{ outstanding: 300 }] })) } as unknown as ProjectDocumentApi
    const onOpenContract = vi.fn()
    render(<ProjectCashSummary project={project} rows={[]} api={api} onOpenContract={onOpenContract} />)
    const button = await screen.findByRole('button', { name: 'Lihat kontrak' })
    expect(screen.getByText('Nilai kontrak').parentElement).toHaveTextContent('Rp 0')
    expect(screen.queryByRole('button', { name: 'Isi nilai kontrak' })).not.toBeInTheDocument()
    fireEvent.click(button)
    expect(onOpenContract).toHaveBeenCalledOnce()
  })
  it('keeps the missing value non-actionable when no callback is provided', async () => {
    const project = seedFinanceWorkspace().projects[0]
    const api = { getPaymentSummary: vi.fn(async () => ({ contract_total: null, contract_outstanding: null, invoices: [] })) } as unknown as ProjectDocumentApi
    render(<ProjectCashSummary project={project} rows={[]} api={api} />)
    await waitFor(() => expect(screen.getByText('Nilai kontrak').parentElement).toHaveTextContent('—'))
    expect(screen.queryByRole('button', { name: /(?:Isi nilai|Lihat) kontrak/ })).not.toBeInTheDocument()
  })
  it('does not show contract actions while loading or after an error, and retries', async () => {
    const project = seedFinanceWorkspace().projects[0]
    let rejectLoad!: (error: Error) => void
    const getPaymentSummary = vi.fn()
      .mockImplementationOnce(() => new Promise((_, reject) => { rejectLoad = reject }))
      .mockResolvedValueOnce({ contract_total: null, contract_outstanding: null, invoices: [] })
    const api = { getPaymentSummary } as unknown as ProjectDocumentApi
    render(<ProjectCashSummary project={project} rows={[]} api={api} onOpenContract={vi.fn()} />)
    expect(screen.getByText('Memuat rincian kontrak…')).toBeVisible()
    expect(screen.queryByRole('button', { name: /(?:Isi nilai|Lihat) kontrak/ })).not.toBeInTheDocument()
    rejectLoad(new Error('offline'))
    expect(await screen.findByRole('alert')).toHaveTextContent('Rincian kontrak belum dapat dimuat')
    expect(screen.queryByRole('button', { name: /(?:Isi nilai|Lihat) kontrak/ })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Coba lagi' }))
    expect(await screen.findByRole('button', { name: 'Isi nilai kontrak' })).toBeVisible()
    expect(getPaymentSummary).toHaveBeenCalledTimes(2)
  })
  it('shows lifetime cash, category totals and expense percentages with admin fees included', async () => {
    const workspace = seedFinanceWorkspace()
    const project = workspace.projects[0]
    const template = workspace.transactions.find((row) => row.project_id === project.id)!
    const rows: FinanceTransaction[] = [
      { ...template, id: 'in', direction: 'income', amount: 1000, admin_fee: 0, category: 'DP' },
      { ...template, id: 'a', direction: 'expense', amount: 200, admin_fee: 0, category: 'Gaji' },
      { ...template, id: 'b', direction: 'expense', amount: 500, admin_fee: 100, category: 'Bahan', notes: 'Cat untuk Project' },
      { ...template, id: 'other', project_id: 'another-project', direction: 'expense', amount: 999, category: 'Project lain' },
    ]
    const api = { getPaymentSummary: vi.fn(async () => ({ contract_total: 2000, contract_outstanding: 1000, invoices: [{ outstanding: 300 }] })) } as unknown as ProjectDocumentApi
    render(<ProjectCashSummary project={project} rows={rows} api={api} />)
    const region = within(screen.getByRole('region', { name: `Ringkasan kas ${project.name}` }))
    expect(region.getByText('Akumulasi').parentElement).toHaveTextContent('Rp 200')
    const chart = within(screen.getByRole('region', { name: 'Komposisi kas Project' }))
    expect(chart.getByText('Kas masuk').parentElement).toHaveTextContent('Rp 1.000')
    expect(chart.getByText('Gaji').closest('li')).toHaveTextContent('20%')
    expect(chart.getByText('Bahan').closest('li')).toHaveTextContent('60%')
    expect([...chart.getByText('Kas masuk').closest('.project-donut-wrap')!.querySelectorAll('.project-donut-percent')].map((label) => label.textContent)).toEqual(['20%', '60%', '20%'])
    expect(chart.queryByText('Project lain')).toBeNull()
    const statement = within(screen.getByRole('region', { name: 'Rincian kas berdasarkan kategori' }))
    expect(statement.getByRole('columnheader', { name: 'Pemasukan' })).toBeInTheDocument()
    expect(statement.getByRole('columnheader', { name: 'Pengeluaran' })).toBeInTheDocument()
    const incomeCells = within(statement.getByRole('row', { name: /DP/ })).getAllByRole('cell')
    expect(incomeCells[0]).toHaveTextContent('Rp 1.000')
    expect(incomeCells[1]).toBeEmptyDOMElement()
    const expenseCells = within(statement.getByRole('row', { name: /Bahan/ })).getAllByRole('cell')
    expect(expenseCells[0]).toBeEmptyDOMElement()
    expect(expenseCells[1]).toHaveTextContent('Rp 600')
    expect(statement.getByRole('row', { name: /Total pengeluaran/ })).toHaveTextContent('Rp 800')
    expect(statement.getByRole('row', { name: /Akumulasi kas/ })).toHaveTextContent('Rp 200')
    expect(statement.getByRole('row', { name: /Bagian investor/ })).toHaveTextContent('Rp 50')
    expect(statement.getByRole('row', { name: /Laba bersih setelah investor/ })).toHaveTextContent('Rp 150')
    const category = statement.getByRole('button', { name: /Bahan/ })
    expect(category).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(category)
    expect(category).toHaveAttribute('aria-expanded', 'true')
    const details = within(statement.getByRole('list', { name: 'Transaksi Bahan' }))
    expect(details.getByText('Cat untuk Project')).toBeTruthy()
    expect(details.getByText('Termasuk biaya admin Rp 100')).toBeTruthy()
    expect(details.getByText('Rp 600')).toBeTruthy()
    await waitFor(() => expect(api.getPaymentSummary).toHaveBeenCalledWith(project.id))
  })
  it('makes an empty project explicit', () => {
    const project = seedFinanceWorkspace().projects[0]
    const api = { getPaymentSummary: vi.fn(() => new Promise(() => {})) } as unknown as ProjectDocumentApi
    render(<ProjectCashSummary project={project} rows={[]} api={api} />)
    expect(screen.getByText('Belum ada pemasukan.')).toBeTruthy()
    expect(screen.getByText('Belum ada pemasukan atau pengeluaran.')).toBeTruthy()
  })
  it('exposes an icon-only PDF export for the cash details and downloads a real PDF', async () => {
    const workspace = seedFinanceWorkspace()
    const project = workspace.projects[0]
    const template = workspace.transactions.find((row) => row.project_id === project.id)!
    const rows: FinanceTransaction[] = [{ ...template, id: 'in', direction: 'income', amount: 900_000, admin_fee: 0, category: 'DP' }]
    const api = { getPaymentSummary: vi.fn(() => new Promise(() => {})) } as unknown as ProjectDocumentApi
    const created: Blob[] = []
    const downloads: string[] = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => { created.push(blob as Blob); return 'blob:test' })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { downloads.push(this.download) })
    render(<NotificationProvider><ProjectCashSummary project={project} rows={rows} api={api} /></NotificationProvider>)

    const button = screen.getByRole('button', { name: 'Unduh Rincian Kas PDF' })
    expect(button).toHaveAttribute('title', 'Unduh Rincian Kas PDF')
    expect(button.textContent).toBe('')
    fireEvent.click(button)
    expect(await screen.findByRole('status')).toHaveTextContent('PDF Rincian Kas disiapkan.')
    expect(downloads).toHaveLength(1)
    expect(downloads[0]).toMatch(/^rincian-kas-.*\.pdf$/)
    expect((created[0] as Blob).type).toBe('application/pdf')
  })
  it('disables the PDF export when the project has no cash rows', () => {
    const project = seedFinanceWorkspace().projects[0]
    const api = { getPaymentSummary: vi.fn(() => new Promise(() => {})) } as unknown as ProjectDocumentApi
    render(<ProjectCashSummary project={project} rows={[]} api={api} />)
    expect(screen.getByRole('button', { name: 'Unduh Rincian Kas PDF' })).toBeDisabled()
  })
  it.each([
    ['Holla', 'active', 'Rp 50', 'Rp 550'],
    ['Holla', 'completed', 'Rp 50', 'Rp 550'],
    ['Texturin Surabaya', 'active', 'Rp 50', 'Rp 550'],
    ['Hojja', 'active', 'Tidak berlaku', 'Rp 600'],
    ['Texturin Bali', 'completed', 'Tidak berlaku', 'Rp 600'],
  ] as const)('shows the correct investor calculation for %s (%s)', (company, status, investor, net) => {
    const workspace = seedFinanceWorkspace()
    const project = { ...workspace.projects[0], company, status }
    const template = workspace.transactions.find((row) => row.project_id === project.id)!
    const rows: FinanceTransaction[] = [
      { ...template, id: 'income-example', direction: 'income', amount: 1000, admin_fee: 0, category: 'DP' },
      { ...template, id: 'expense-example', direction: 'expense', amount: 400, admin_fee: 0, category: 'Bahan' },
    ]
    const api = { getPaymentSummary: vi.fn(() => new Promise(() => {})) } as unknown as ProjectDocumentApi
    render(<ProjectCashSummary project={project} rows={rows} api={api} />)
    const statement = within(screen.getByRole('region', { name: 'Rincian kas berdasarkan kategori' }))
    expect(statement.getByText(new RegExp(`^${company} ·`))).toBeTruthy()
    expect(statement.getByRole('row', { name: /Bagian investor/ })).toHaveTextContent(investor)
    expect(statement.getByRole('row', { name: /Laba bersih/ })).toHaveTextContent(net)
  })
  it('treats admin fees on incoming and outgoing transactions as expenses once', () => {
    const workspace = seedFinanceWorkspace()
    const project = workspace.projects[0]
    const template = workspace.transactions.find((row) => row.project_id === project.id)!
    const rows: FinanceTransaction[] = [
      { ...template, id: 'in-fee', direction: 'income', amount: 1000, admin_fee: 50, category: 'DP', notes: 'Pembayaran klien' },
      { ...template, id: 'out-fee', direction: 'expense', amount: 500, admin_fee: 100, category: 'Bahan', notes: 'Pembelian cat' },
    ]
    const api = { getPaymentSummary: vi.fn(() => new Promise(() => {})) } as unknown as ProjectDocumentApi
    render(<ProjectCashSummary project={project} rows={rows} api={api} />)
    const summary = within(screen.getByRole('region', { name: `Ringkasan kas ${project.name}` }))
    expect(summary.getAllByText('Kas masuk')[0].parentElement).toHaveTextContent('Rp 1.000')
    expect(summary.getByText('Kas keluar').parentElement).toHaveTextContent('Rp 650')
    expect(summary.getByText('Akumulasi').parentElement).toHaveTextContent('Rp 350')
    const statement = within(screen.getByRole('region', { name: 'Rincian kas berdasarkan kategori' }))
    expect(statement.getByRole('row', { name: /Biaya admin pemasukan/ })).toHaveTextContent('Rp 50')
    expect(statement.getByRole('row', { name: /Bahan/ })).toHaveTextContent('Rp 600')
    fireEvent.click(statement.getByRole('button', { name: /Biaya admin pemasukan/ }))
    expect(statement.getByRole('list', { name: 'Transaksi Biaya admin pemasukan' })).toHaveTextContent('Pembayaran klien')
    const completed = projectProfitAndLoss({ ...project, company: 'Holla', status: 'completed' }, rows)
    expect(completed.investorShare).toBe(50)
    expect(completed.netAfterInvestor).toBe(300)
    for (const status of ['active', 'completed', 'cancelled'] as const) {
      const result = projectProfitAndLoss({ ...project, company: 'Holla', status }, rows, true)
      expect(result.investorShare).toBe(50)
      expect(result.netAfterInvestor).toBe(300)
    }
    const loss = projectProfitAndLoss({ ...project, company: 'Holla', status: 'active' }, [rows[1]], true)
    expect(loss.investorShare).toBe(0)
    expect(loss.netAfterInvestor).toBe(-600)
    expect(projectProfitAndLoss({ ...project, company: 'Hojja', status: 'active' }, rows, true).investorShare).toBe(0)
  })
})
