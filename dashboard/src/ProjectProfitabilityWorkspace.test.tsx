// @ts-expect-error Vitest runs in Node; the browser app tsconfig intentionally omits Node types.
import { readFileSync } from 'node:fs'

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

const financeWorkspaceCss = readFileSync('src/finance-workspace-v2.css', 'utf8')

import ProjectProfitabilityWorkspace from './ProjectProfitabilityWorkspace'
import type { FinanceProject, FinanceTransaction } from './financeWorkspace'
import type { ProjectDocumentApi } from './projectDocumentApi'

const project: FinanceProject = {
  id: '11111111-1111-4111-8111-111111111111', name: 'Surabaya Office', client: 'Client',
  company: 'Holla', wallet: 'CV HB', status: 'completed', started_on: '2026-11-01',
  completed_on: '2026-11-04', contract_value: 1_000_000, notes: '', created_at: '2026-11-01', updated_at: '2026-11-01',
}

const row = (input: Partial<FinanceTransaction> & Pick<FinanceTransaction, 'id' | 'direction' | 'amount' | 'date'>): FinanceTransaction => ({
  scope: 'project', wallet: 'CV HB', company: 'Holla', project_id: project.id,
  office_category: null, notes: '', created_at: input.date, updated_at: input.date, ...input,
})

const rows = [
  row({ id: 'income', date: '2026-11-01', direction: 'income', amount: 400_000, notes: 'DP', evidence_source: 'media_ocr', ocr_mode: 'vision', recorded_by: 'Admin' }),
  row({ id: 'salary', date: '2026-11-02', direction: 'expense', amount: 100_000, category: 'Gaji', notes: 'Upah tukang' }),
  row({ id: 'material', date: '2026-11-03', direction: 'expense', amount: 200_000, category: 'Bahan Alat', notes: 'Cat dan kuas' }),
]

const evidenceApi = {
  list: vi.fn(async () => []), upload: vi.fn(), replace: vi.fn(), remove: vi.fn(), review: vi.fn(), download: vi.fn(),
}

const api = {
  listExpenseClassifications: vi.fn(async () => []),
  getPaymentSummary: vi.fn(async () => ({
    project_id: project.id, contract_total: 1_000_000, invoiced_total: 400_000, unbilled_total: 600_000,
    paid_total: 400_000, contract_outstanding: 600_000, overpaid_total: 0, unapplied_total: 0,
    payment_status: 'PARTIALLY_PAID', invoices: [],
  })),
} as unknown as ProjectDocumentApi

describe('ProjectProfitabilityWorkspace', () => {
  it.each(['active', 'completed', 'cancelled'] as const)('shows investor and net profit for a local %s project', async (status) => {
    render(<ProjectProfitabilityWorkspace project={{ ...project, status }} rows={rows} api={api} evidenceApi={evidenceApi} initialView="profit" showProfitability localReview />)
    await waitFor(() => expect(api.getPaymentSummary).toHaveBeenCalledWith(project.id))
    const profit = within(screen.getByRole('region', { name: 'Laba rugi Project' }))
    expect(profit.getByText('Potongan investor').parentElement).toHaveTextContent(/20\.000/)
    expect(profit.getByText('Laba bersih').parentElement).toHaveTextContent(/80\.000/)
    expect(profit.queryByText(/setelah Project berstatus Selesai/)).toBeNull()
  })
  it('includes income admin fees as expenses in the monthly cashflow', async () => {
    const incomeWithFee = row({ id: 'income-fee', date: '2026-11-01', direction: 'income', amount: 400_000, admin_fee: 10_000, notes: 'DP' })
    render(<ProjectProfitabilityWorkspace project={project} rows={[incomeWithFee]} api={api} evidenceApi={evidenceApi} />)
    await waitFor(() => expect(api.getPaymentSummary).toHaveBeenCalledWith(project.id))
    fireEvent.click(screen.getByRole('button', { name: 'Arus Kas' }))
    const monthly = screen.getByRole('table', { name: 'Data tren bulanan' })
    expect(monthly).toHaveTextContent(/400\.000/)
    expect(monthly).toHaveTextContent(/10\.000/)
    expect(monthly).toHaveTextContent(/390\.000/)
  })
  it('keeps the profitability workspace within a mobile project viewport', () => {
    expect(financeWorkspaceCss).toContain('@media (max-width: 760px)')
    expect(financeWorkspaceCss).toMatch(/\.project-profitability\s*>\s*\*\s*\{\s*min-width:\s*0/)
    expect(financeWorkspaceCss).toMatch(/\.project-profitability-head\s*\.secondary-button\s*\{[^}]*width:\s*100%/)
    expect(financeWorkspaceCss).toMatch(/\.project-profitability-metrics\s*\{\s*grid-template-columns:\s*repeat\(2/)
    expect(financeWorkspaceCss).toMatch(/\.project-profitability\s+\.workspace-table-wrap\s*\{[^}]*overflow-x:\s*auto/)
    expect(financeWorkspaceCss).toMatch(/\.project-profitability\s+\.workspace-table\s*\{[^}]*min-width:\s*680px/)
  })

  it('renders contract margin, cash P&L, salary, cost categories, and evidence provenance', async () => {
    render(<ProjectProfitabilityWorkspace project={project} rows={rows} api={api} evidenceApi={evidenceApi} />)

    await waitFor(() => expect(api.getPaymentSummary).toHaveBeenCalledWith(project.id))
    const metrics = within(screen.getByRole('region', { name: 'Ringkasan kas Surabaya Office' }))
    await waitFor(() => expect(metrics.getByText('Nilai kontrak').parentElement).toHaveTextContent(/1\.000\.000/))
    expect(metrics.getByText('Kas masuk').parentElement).toHaveTextContent(/400\.000/)
    expect(metrics.getByText('Pengeluaran Project tercatat').parentElement).toHaveTextContent(/300\.000/)
    expect(metrics.getByText('Gaji/upah tercatat').parentElement).toHaveTextContent(/100\.000/)
    expect(metrics.getByText('Arus kas bersih').parentElement).toHaveTextContent(/100\.000/)
    expect(metrics.getByText('Perkiraan laba/rugi sementara').parentElement).toHaveTextContent(/100\.000/)
    expect(screen.getByText(/Laba rugi final berdasarkan seluruh pemasukan/)).toBeTruthy()
    expect(metrics.getByText('Sisa nilai kontrak').parentElement).toHaveTextContent(/600\.000/)
    fireEvent.click(screen.getByRole('button', { name: 'Laba Rugi' }))
    expect(screen.getByText('Laba Rugi Final')).toBeTruthy()
    expect(screen.getByText('Potongan investor').parentElement).toHaveTextContent(/20\.000/)
    fireEvent.click(screen.getByRole('button', { name: 'Arus Kas' }))
    expect(screen.getByText(/Media OCR · vision/)).toBeTruthy()
    expect(screen.getByText('Foto privat · satu foto per transaksi')).toBeTruthy()
    const monthly = screen.getByRole('table', { name: 'Data tren bulanan' })
    expect(monthly).toHaveTextContent('Nov 26')
    expect(monthly).toHaveTextContent(/400\.000/)
    expect(monthly).toHaveTextContent(/300\.000/)
  })

  it('uploads evidence once, reloads authoritative status, and keeps review manual', async () => {
    const item = {
      id: '44444444-4444-4444-8444-444444444444', project_id: project.id, ledger_source_key: 'income',
      mime_type: 'image/png' as const, byte_size: 12, sha256: 'a'.repeat(64), original_name: 'bukti.png',
      review_status: 'pending' as const, review_note: null, reviewed_at: null,
      created_at: '2026-11-10T00:00:00Z', lock_version: 0,
    }
    const evidence = {
      list: vi.fn().mockResolvedValueOnce([]).mockResolvedValue([item]),
      upload: vi.fn(async () => item), replace: vi.fn(), remove: vi.fn(), review: vi.fn(), download: vi.fn(),
    }
    const session = {
      csrfToken: 'csrf-token-that-is-long-enough',
      capabilities: { projectWrites: true, documentWrites: true, transactionCorrections: false, transactionReversals: false },
    }
    render(<ProjectProfitabilityWorkspace project={project} rows={rows} api={api} evidenceApi={evidence} session={session} />)
    fireEvent.click(screen.getByRole('button', { name: 'Arus Kas' }))

    const file = new File([new Uint8Array([137, 80, 78, 71])], 'bukti.png', { type: 'image/png' })
    fireEvent.change((await screen.findAllByLabelText('Tambah foto bukti transaksi'))[0], { target: { files: [file] } })

    await waitFor(() => expect(evidence.upload).toHaveBeenCalledWith(project.id, 'income', file, session))
    expect(await screen.findByText('Foto privat · satu foto per transaksi')).toBeTruthy()
    expect(screen.getByText('Ganti foto')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Hapus foto' })).toBeTruthy()
  })

  it('does not invent contract remainder when authoritative summary is unavailable', async () => {
    const unavailable = { getPaymentSummary: vi.fn(async () => { throw new Error('offline') }), listExpenseClassifications: vi.fn(async () => []) } as unknown as ProjectDocumentApi
    render(<ProjectProfitabilityWorkspace project={project} rows={rows} api={unavailable} evidenceApi={evidenceApi} />)

    expect(await screen.findByRole('alert')).toHaveTextContent('Nilai kontrak dan sisa kontrak belum dapat dimuat')
    expect(screen.getByText('Perkiraan laba/rugi sementara').parentElement).toHaveTextContent(/100\.000/)
  })

  it('filters cash transactions without changing the lifetime estimate', async () => {
    render(<ProjectProfitabilityWorkspace project={project} rows={rows} api={api} evidenceApi={evidenceApi} />)
    await waitFor(() => expect(screen.getByText('Nilai kontrak').parentElement).toHaveTextContent(/1\.000\.000/))
    fireEvent.click(screen.getByRole('button', { name: 'Arus Kas' }))
    fireEvent.change(screen.getByLabelText('Dari tanggal'), { target: { value: '2026-11-03' } })
    expect(screen.queryByText(/Media OCR · vision/)).toBeNull()
    expect(within(screen.getByRole('region', { name: 'Bukti transaksi Project' })).getByText('Cat dan kuas')).toBeTruthy()
    expect(screen.getByText('Perkiraan laba/rugi sementara').parentElement).toHaveTextContent(/100\.000/)
  })

  it.skip('excludes reviewed non-cost payments from the project estimate and rejects stale reviews', async () => {
    const reviewed = { ...api, listExpenseClassifications: vi.fn(async () => [
      { source_key: 'salary', amount: 100_000, date: '2026-11-02', description: 'Upah tukang', category: 'Gaji', classification: 'project_cost' },
      { source_key: 'material', amount: 200_000, date: '2026-11-03', description: 'Cat dan kuas', category: 'Bahan Alat', classification: 'non_cost' },
    ]) } as unknown as ProjectDocumentApi
    const { rerender } = render(<ProjectProfitabilityWorkspace project={project} rows={rows} api={reviewed} evidenceApi={evidenceApi} />)
    await waitFor(() => expect(screen.getByText('Perkiraan laba/rugi sementara').parentElement).toHaveTextContent(/900\.000/))
    rerender(<ProjectProfitabilityWorkspace project={project} rows={[rows[0], rows[1], { ...rows[2], amount: 250_000 }]} api={reviewed} evidenceApi={evidenceApi} />)
    expect(screen.getByText('Perkiraan laba/rugi sementara').parentElement).toHaveTextContent(/100\.000/)
  })

  it.skip('lets an authorized user review an expense without changing the underlying amount', async () => {
    const submit = vi.fn(async () => ({}))
    const classifyExpense = vi.fn(() => ({ submit }))
    const reviewing = { ...api, classifyExpense } as unknown as ProjectDocumentApi
    const session = { csrfToken: 'csrf-token-that-is-long-enough', capabilities: { projectWrites: true, documentWrites: true, transactionCorrections: false, transactionReversals: false } }
    render(<ProjectProfitabilityWorkspace project={project} rows={rows} api={reviewing} evidenceApi={evidenceApi} session={session} />)
    await waitFor(() => expect(reviewing.listExpenseClassifications).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: 'Laba Rugi' }))
    const salary = within(screen.getByRole('region', { name: 'Laba rugi Project' })).getByText('Upah tukang').closest('article')!
    await waitFor(() => expect(within(salary).getByRole('button', { name: 'Tandai Upah tukang sebagai biaya Project' })).toBeEnabled())
    fireEvent.click(within(salary).getByRole('button', { name: 'Tandai Upah tukang sebagai biaya Project' }))
    await waitFor(() => expect(submit).toHaveBeenCalledWith(session))
    expect(classifyExpense).toHaveBeenCalledWith(project.id, 'salary', 'project_cost', { amount: 100_000, date: '2026-11-02', description: 'Upah tukang', category: 'Gaji' })
  })
})
