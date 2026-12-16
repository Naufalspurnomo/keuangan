import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import ProjectHealthBoard from './ProjectHealthBoard'
import type { ProjectSummary } from './snapshot'

const project = (name: string, portfolio: 'Hollawall' | 'Texturin'): ProjectSummary => ({
  name,
  portfolio,
  net_cashflow: 0,
  lifecycle_status: 'active',
  health: 'overdue',
  age_days: 200,
  started_on: '2026-01-01',
  first_activity_on: '2026-01-02',
  last_activity_on: '2026-10-20',
})

afterEach(cleanup)

describe('project candle data', () => {
  it('survives malformed snapshot dates and accepts ISO timestamps', () => {
    render(<ProjectHealthBoard projects={[{ ...project('Timestamp', 'Hollawall'), last_activity_on: '2026-10-20T12:30:00Z' }]} asOf="2026-10-21" onOpen={vi.fn()} />)
    expect(screen.queryByText(/Invalid Date/)).toBeNull()
    expect(screen.getByText(/aktivitas terakhir 20 Okt 2026/)).toBeTruthy()
  })

  it('uses actual project data without a simulation control', () => {
    render(<ProjectHealthBoard projects={[project('Actual Age', 'Hollawall')]} asOf="2026-10-21" onOpen={vi.fn()} />)
    expect(screen.getAllByText('200 hari').length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: /Demo variasi/i })).toBeNull()
    expect(document.body.textContent).not.toMatch(/demo/i)
  })

  it('reports unmarked projects and exposes complete row context', () => {
    const unmarked = { ...project('Tanpa Marker', 'Hollawall'), health: 'unmarked' as const, lifecycle_status: 'unmarked' as const, age_days: null }
    render(<ProjectHealthBoard projects={[unmarked]} asOf="2026-10-21" onOpen={vi.fn()} />)
    expect(screen.getAllByText('Belum ditandai').length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: /Buka transaksi Project Tanpa Marker, Hollawall, 0 transaksi/ })).toBeTruthy()
  })
})
