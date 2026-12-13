import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import ProjectLifecycleMarketChart, { ageBand } from './ProjectLifecycleMarketChart'
import type { CompanyId, FinanceProject, FinanceTransaction } from './financeWorkspace'

const project = (id: string, name: string, company: CompanyId, status: FinanceProject['status'], started_on: string, completed_on: string | null = null): FinanceProject => ({
  id, name, company, status, started_on, completed_on, wallet: company === 'Holla' || company === 'Hojja' ? 'CV HB' : company === 'Texturin Bali' ? 'TX Bali' : 'TX SBY',
  client: '', contract_value: null, notes: '', created_at: `${started_on}T00:00:00Z`, updated_at: `${completed_on ?? started_on}T00:00:00Z`,
})

const projects: FinanceProject[] = [
  project('h-old', 'Holla Lama', 'Holla', 'completed', '2026-01-10', '2026-03-12'),
  project('h-active', 'Holla Terbaru', 'Holla', 'active', '2026-10-18'),
  project('hj-active', 'Hojja Aktif', 'Hojja', 'active', '2026-08-01'),
  project('bali-active', 'Bali Aktif', 'Texturin Bali', 'active', '2026-07-01'),
  project('sby-done', 'Surabaya Selesai', 'Texturin Surabaya', 'completed', '2026-03-01', '2026-09-01'),
]

const transactions: FinanceTransaction[] = [
  { id: 't1', date: '2026-01-12', direction: 'income', amount: 10, scope: 'project', wallet: 'CV HB', company: 'Holla', project_id: 'h-old', office_category: null, notes: '', created_at: '', updated_at: '' },
  { id: 't2', date: '2026-03-10', direction: 'expense', amount: 5, scope: 'project', wallet: 'CV HB', company: 'Holla', project_id: 'h-old', office_category: null, notes: '', created_at: '', updated_at: '' },
]

const choose = (company: CompanyId) => fireEvent.click(screen.getByRole('button', { name: `Lihat timeline ${company}` }))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('ProjectLifecycleMarketChart', () => {
  it.each([
    [0, 'new'], [14, 'new'], [15, 'steady'], [30, 'steady'], [31, 'watch'],
    [60, 'watch'], [61, 'late'], [90, 'late'], [91, 'overdue'],
  ] as const)('maps %i lifecycle days to the %s age band', (days, expected) => {
    expect(ageBand(days)).toBe(expected)
  })

  it('starts with a four-company overview, then opens one shared annual instrument', () => {
    const { container } = render(<ProjectLifecycleMarketChart projects={projects} transactions={transactions} year={2026} asOf={new Date('2026-10-28T12:00:00+07:00')} onOpen={vi.fn()} />)

    expect(screen.getByRole('region', { name: 'Ringkasan portfolio 2026' })).toBeTruthy()
    expect(container.querySelectorAll('[data-company-summary]')).toHaveLength(4)
    const logos = [...container.querySelectorAll('[data-company-summary]')].map(button => [
      button.getAttribute('data-company-summary'), button.querySelector('img')?.alt,
    ])
    expect(logos).toEqual([
      ['Holla', 'Logo Holla'], ['Hojja', 'Logo Hojja'],
      ['Texturin Bali', 'Logo Texturin'], ['Texturin Surabaya', 'Logo Texturin'],
    ])
    expect(container.querySelectorAll('.project-market-canvas')).toHaveLength(0)
    choose('Holla')
    expect(container.querySelectorAll('.project-market-canvas')).toHaveLength(1)
    expect(container.querySelectorAll('.project-market-viewport')).toHaveLength(1)
    expect(container.querySelectorAll('.project-market-axis')).toHaveLength(1)
    expect(container.querySelectorAll('.project-market-month')).toHaveLength(12)
    expect(screen.getByRole('region', { name: 'Timeline lifecycle Project 2026 Holla' })).toBeTruthy()
    expect(container.querySelector('[data-project-company]')?.getAttribute('data-project-company')).toBe('Holla')
    expect(container.querySelectorAll('[data-project-candle]')).toHaveLength(2)
  })

  it('uses newest-to-oldest month order on the shared axis', () => {
    const { container } = render(<ProjectLifecycleMarketChart projects={projects} transactions={transactions} year={2026} asOf={new Date('2026-10-28T12:00:00+07:00')} onOpen={vi.fn()} />)
    choose('Holla')
    const months = [...container.querySelectorAll<HTMLElement>('.project-market-month')].map((month) => ({
      label: month.textContent?.trim(),
      position: Number.parseFloat(month.style.getPropertyValue('--month-position')),
    }))

    expect(months.map(({ label }) => label)).toEqual(['DES', 'NOV', 'OKT', 'SEP', 'AGU', 'JUL', 'JUN', 'MEI', 'APR', 'MAR', 'FEB', 'JAN'])
    expect(months[0].position).toBe(0)
    expect(months.at(-1)?.position).toBeGreaterThan(90)
    expect(months.every(({ position }, index) => index === 0 || position > months[index - 1].position)).toBe(true)
  })

  it('keeps project order, transaction rail, age band, and completion end-cap', () => {
    const { container } = render(<ProjectLifecycleMarketChart projects={projects} transactions={transactions} year={2026} asOf={new Date('2026-10-28T12:00:00+07:00')} onOpen={vi.fn()} />)
    choose('Holla')
    const holla = container.querySelector('[data-project-company="Holla"]') as HTMLElement
    const complete = holla.querySelector('[data-project-id="h-old"]') as HTMLElement
    const active = holla.querySelector('[data-project-id="h-active"]') as HTMLElement

    expect([...holla.querySelectorAll('[data-project-candle]')].map((node) => node.getAttribute('data-project-candle'))).toEqual(['Holla Lama', 'Holla Terbaru'])
    expect(complete.querySelector('.project-market-wick')).toBeTruthy()
    expect(complete.querySelector('.project-market-completed')?.textContent).toContain('Selesai')
    expect(active.querySelector('.project-market-completed')).toBeNull()
    expect(complete.getAttribute('data-age-band')).toBe('late')
    expect(complete.getAttribute('aria-label')).toContain('2 transaksi')
    expect(complete.getAttribute('aria-label')).toContain('Rp 5')
    expect(complete.querySelector('.project-market-project-meta')?.textContent).toContain('01✓Selesai')
    expect(active.querySelector('.project-market-project-meta')?.textContent).toContain('02●Aktif')
  })

  it('keeps a long Project name available beyond the three-line visual clamp', () => {
    const name = 'Finishing dinding travertine lobi dan koridor utama — Hotel Arunika Sanur'
    const longProject = project('long-name', name, 'Holla', 'active', '2026-08-01')
    const { container } = render(<ProjectLifecycleMarketChart projects={[longProject]} transactions={[]} year={2026} asOf={new Date('2026-10-28T12:00:00+07:00')} onOpen={vi.fn()} />)
    choose('Holla')

    const label = container.querySelector('.project-market-project-label')
    expect(label?.getAttribute('data-full-name')).toBe(name)
    expect(label?.querySelector('strong')?.textContent).toBe(name)
    expect(label?.querySelector('.project-market-project-name')?.textContent).toBe('Finishing dinding travertine lobi dan koridor utama')
    expect(label?.querySelector('.project-market-project-context')?.textContent).toBe('Hotel Arunika Sanur')
    expect(label?.querySelector('.project-market-project-meta')?.textContent).toBe('01●Aktif')
  })

  it('handles a completed project without a completion date', () => {
    const legacy = project('legacy', 'Selesai Tanpa Tanggal', 'Holla', 'completed', '2026-09-01')
    const { container } = render(<ProjectLifecycleMarketChart projects={[legacy]} transactions={[]} year={2026} asOf={new Date('2026-11-19T12:00:00+07:00')} onOpen={vi.fn()} />)
    choose('Holla')
    const mark = container.querySelector('[data-project-id="legacy"]') as HTMLElement

    expect(mark).toBeTruthy()
    expect(mark.getAttribute('aria-label')).toContain('selesai Belum dipilih')
    expect(mark.querySelector('.project-market-completed')).toBeTruthy()
  })

  it('selects a project before exposing explicit open and quick-complete actions', () => {
    const onOpen = vi.fn()
    const onQuickComplete = vi.fn()
    const { container } = render(<ProjectLifecycleMarketChart projects={projects} transactions={transactions} year={2026} asOf={new Date('2026-10-28T12:00:00+07:00')} onOpen={onOpen} onQuickComplete={onQuickComplete} />)
    choose('Holla')
    const mark = container.querySelector('[data-project-id="h-active"]') as HTMLButtonElement

    expect(screen.queryByRole('button', { name: 'Buka Project' })).toBeNull()
    fireEvent.click(mark)
    expect(mark).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText('Project terpilih Holla Terbaru').textContent).toContain('Holla Terbaru')
    fireEvent.click(screen.getByRole('button', { name: 'Buka Project' }))
    fireEvent.click(screen.getByRole('button', { name: 'Selesaikan Project' }))
    expect(onOpen).toHaveBeenCalledWith(projects[1])
    expect(onQuickComplete).toHaveBeenCalledWith(projects[1])
  })

  it('does not expose quick completion for completed selection', () => {
    const { container } = render(<ProjectLifecycleMarketChart projects={projects} transactions={transactions} year={2026} asOf={new Date('2026-10-28T12:00:00+07:00')} onOpen={vi.fn()} onQuickComplete={vi.fn()} />)
    choose('Holla')
    fireEvent.click(container.querySelector('[data-project-id="h-old"]') as HTMLButtonElement)
    expect(screen.getByRole('button', { name: 'Buka Project' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Selesaikan Project' })).toBeNull()
  })

  it('opens on double-click but retains single-click selection', () => {
    const onOpen = vi.fn()
    const { container } = render(<ProjectLifecycleMarketChart projects={projects} transactions={transactions} year={2026} asOf={new Date('2026-10-28T12:00:00+07:00')} onOpen={onOpen} />)
    choose('Holla')
    const mark = container.querySelector('[data-project-id="h-active"]') as HTMLButtonElement
    fireEvent.click(mark)
    expect(onOpen).not.toHaveBeenCalled()
    fireEvent.doubleClick(mark)
    expect(onOpen).toHaveBeenCalledWith(projects[1])
  })

  it('zooms the shared tape, pans horizontally, and leaves ordinary vertical wheel to the page', () => {
    const { container } = render(<ProjectLifecycleMarketChart projects={projects} transactions={transactions} year={2026} asOf={new Date('2026-10-28T12:00:00+07:00')} onOpen={vi.fn()} />)
    choose('Holla')
    const viewport = container.querySelector('.project-market-viewport') as HTMLDivElement
    const chart = container.querySelector('.project-market-chart') as HTMLElement
    Object.defineProperties(viewport, {
      scrollWidth: { value: 1600, configurable: true }, clientWidth: { value: 500, configurable: true },
      setPointerCapture: { value: vi.fn(), configurable: true }, hasPointerCapture: { value: vi.fn(() => false), configurable: true },
    })

    const before = chart.style.getPropertyValue('--market-width')
    fireEvent.click(screen.getByRole('button', { name: 'Perbesar timeline' }))
    expect(chart.style.getPropertyValue('--market-width')).not.toBe(before)
    expect(screen.getByText('Skala kolom 120%')).toBeTruthy()

    const ordinary = new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true })
    act(() => { expect(viewport.dispatchEvent(ordinary)).toBe(true) })
    expect(ordinary.defaultPrevented).toBe(false)
    expect(screen.getByText('Skala kolom 120%')).toBeTruthy()

    viewport.scrollLeft = 100
    const horizontal = new WheelEvent('wheel', { deltaY: 80, shiftKey: true, bubbles: true, cancelable: true })
    act(() => { expect(viewport.dispatchEvent(horizontal)).toBe(false) })
    expect(viewport.scrollLeft).toBe(180)

    fireEvent.pointerDown(viewport, { pointerType: 'mouse', button: 0, pointerId: 7, clientX: 200 })
    fireEvent.pointerMove(viewport, { pointerType: 'mouse', pointerId: 7, clientX: 140 })
    fireEvent.pointerUp(viewport, { pointerType: 'mouse', pointerId: 7, clientX: 140 })
    expect(viewport.scrollLeft).toBeGreaterThan(180)

    viewport.scrollLeft = 200
    viewport.scrollTop = 0
    fireEvent.pointerDown(viewport, { pointerType: 'touch', pointerId: 12, clientX: 180, clientY: 120 })
    fireEvent.pointerMove(viewport, { pointerType: 'touch', pointerId: 12, clientX: 120, clientY: 150 })
    fireEvent.pointerUp(viewport, { pointerType: 'touch', pointerId: 12, clientX: 120, clientY: 150 })
    expect(viewport.scrollLeft).toBeGreaterThan(200)
    expect(viewport.scrollTop).toBe(0)

    fireEvent.click(screen.getByRole('button', { name: 'Pas tahun' }))
    expect(screen.getByText('Skala kolom 100%')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Terbaru' }))
    expect(viewport.scrollLeft).toBe(1100)
  })

  it('uses one company selector on compact screens', () => {
    const listeners: Array<() => void> = []
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
      matches: query === '(max-width: 700px)',
      addEventListener: (_event: string, listener: () => void) => listeners.push(listener),
      removeEventListener: vi.fn(),
    })))
    const { container } = render(<ProjectLifecycleMarketChart projects={projects} transactions={transactions} year={2026} asOf={new Date('2026-10-28T12:00:00+07:00')} onOpen={vi.fn()} />)

    expect(screen.getByRole('combobox', { name: 'Perusahaan grafik' })).toHaveValue('all')
    expect(container.querySelectorAll('[data-project-company]')).toHaveLength(0)
    fireEvent.change(screen.getByRole('combobox', { name: 'Perusahaan grafik' }), { target: { value: 'Texturin Bali' } })
    expect(container.querySelectorAll('[data-project-company]')).toHaveLength(1)
    expect(container.querySelector('[data-project-company]')?.getAttribute('data-project-company')).toBe('Texturin Bali')
  })

  it('keeps sparse portfolios understandable from overview to timeline', () => {
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
      matches: query === '(max-width: 700px)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })))
    const onlyTexturin = project('only-texturin', 'Project Texturin', 'Texturin Surabaya', 'active', '2026-08-01')
    const { container } = render(<ProjectLifecycleMarketChart projects={[onlyTexturin]} transactions={[]} year={2026} asOf={new Date('2026-10-28T12:00:00+07:00')} onOpen={vi.fn()} />)

    expect(screen.getByRole('combobox', { name: 'Perusahaan grafik' })).toHaveValue('all')
    expect(screen.getByRole('button', { name: 'Lihat timeline Texturin Surabaya' })).toBeTruthy()
    fireEvent.change(screen.getByRole('combobox', { name: 'Perusahaan grafik' }), { target: { value: 'Texturin Surabaya' } })
    expect(container.querySelector('[data-project-company]')?.getAttribute('data-project-company')).toBe('Texturin Surabaya')
    expect(container.querySelectorAll('[data-project-candle]')).toHaveLength(1)
  })

  it('renders concise, non-color-only legend labels', () => {
    const { container } = render(<ProjectLifecycleMarketChart projects={projects} transactions={transactions} year={2026} asOf={new Date('2026-10-28T12:00:00+07:00')} onOpen={vi.fn()} />)
    choose('Holla')
    expect(container.querySelectorAll('.age-band-swatches > i')).toHaveLength(5)
    expect(screen.getByText('Umur Project')).toBeTruthy()
    expect(screen.getByText('Rentang transaksi')).toBeTruthy()
    expect(screen.getByText('Project selesai')).toBeTruthy()
  })
})
