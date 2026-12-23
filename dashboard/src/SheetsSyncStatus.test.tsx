import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { NotificationProvider } from './Notifications'
import SheetsSyncStatus from './SheetsSyncStatus'
import type { SheetsSync } from './types'

afterEach(cleanup)
const view = (sync?: SheetsSync) => <NotificationProvider><SheetsSyncStatus sync={sync} /></NotificationProvider>

it('stays hidden when the server does not report a status', () => {
  render(view())
  expect(screen.queryByText(/Spreadsheets/)).toBeNull()
})
it('shows the last successful sync in Jakarta time without a toast', () => {
  render(view({ status: 'synced', last_synced_at: '2026-01-02T03:15:00+00:00' }))
  expect(screen.getByText(/2 Jan.*10\.15 WIB/)).toBeInTheDocument()
  expect(screen.queryByRole('status')).toBeNull()
})
it('warns once on failure and confirms recovery', () => {
  const failed: SheetsSync = { status: 'failed', last_synced_at: null }
  const { rerender } = render(view({ status: 'synced', last_synced_at: null }))
  rerender(view(failed)); rerender(view({ ...failed }))
  expect(screen.getAllByText(/Sinkronisasi Spreadsheets gagal/)).toHaveLength(1)
  rerender(view({ status: 'pending', last_synced_at: null }))
  rerender(view({ status: 'synced', last_synced_at: null }))
  expect(screen.getByText('Spreadsheets kembali tersinkron.')).toBeInTheDocument()
})
