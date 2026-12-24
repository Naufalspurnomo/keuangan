import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'

import { defaultReportFilters } from './financeView'
import { seedDemoFinanceWorkspace } from './demoFinanceFixtures'
import ReportsWorkspace from './ReportsWorkspace'

beforeEach(() => { sessionStorage.clear() })


describe('canonical report center', () => {
  it('offers every required report dataset and switches the preview table', () => {
    render(<ReportsWorkspace workspace={seedDemoFinanceWorkspace()} />)

    const reportType = screen.getByRole('combobox', { name: 'Jenis laporan' })
    expect(screen.getAllByRole('option').filter((option) => option.closest('select') === reportType)).toHaveLength(7)

    fireEvent.change(reportType, { target: { value: 'debt-aging' } })
    expect(screen.getByRole('heading', { name: 'Umur Hutang' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'Outstanding' })).toBeInTheDocument()
  })

  it('shows canonical authority metadata in live mode', () => {
    const workspace = seedDemoFinanceWorkspace()
    workspace.mode = 'live'
    workspace.live_source = 'Hollawall PostgreSQL canonical ledger'
    workspace.live_data_through = '2026-11-12T10:00:00+00:00'

    render(<ReportsWorkspace workspace={workspace} />)

    expect(screen.getByText('Hollawall PostgreSQL canonical ledger')).toBeInTheDocument()
    expect(screen.getByText(/Sampai 12 Nov 2026/)).toBeInTheDocument()
  })

  it('shows the latest transaction date for demo reports', () => {
    const workspace = seedDemoFinanceWorkspace()
    const lastDate = workspace.transactions.map((row) => row.date).sort().at(-1)!
    render(<ReportsWorkspace workspace={workspace} />)
    expect(screen.queryByText(/Sampai belum ada transaksi/)).not.toBeInTheDocument()
    expect(screen.getByText(new RegExp(`Sampai .*${lastDate.slice(0, 4)}`))).toBeInTheDocument()
  })

  it('ignores malformed stored report dates and restores valid ones', () => {
    const workspace = seedDemoFinanceWorkspace()
    const defaults = defaultReportFilters(workspace)
    sessionStorage.setItem('hollawall-report-view-v1', JSON.stringify({
      filters: { dateFrom: 'bukan-tanggal', dateTo: '2026-99-99' },
      reportType: 'cashflow',
    }))
    const first = render(<ReportsWorkspace workspace={workspace} />)
    expect(screen.getByLabelText('Dari tanggal')).toHaveValue(defaults.dateFrom)
    expect(screen.getByLabelText('Sampai tanggal')).toHaveValue(defaults.dateTo)
    first.unmount()

    sessionStorage.setItem('hollawall-report-view-v1', JSON.stringify({
      filters: { dateFrom: '2026-01-02', dateTo: '2026-02-03' },
      reportType: 'cashflow',
    }))
    render(<ReportsWorkspace workspace={workspace} />)
    expect(screen.getByLabelText('Dari tanggal')).toHaveValue('2026-01-02')
    expect(screen.getByLabelText('Sampai tanggal')).toHaveValue('2026-02-03')
  })
})
