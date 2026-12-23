import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import PendingWriteNotice from './PendingWriteNotice'
import { pendingWritesSnapshot } from './pendingWriteGuard'

const STORAGE_KEY = 'hollawall.pending-write.debt'

function seedPending() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({
    signature: 'sig',
    idempotencyKey: 'abcdefghijklmnop1234',
    createdAt: Date.now(),
  }))
}

beforeEach(() => localStorage.clear())
afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('PendingWriteNotice', () => {
  it('renders for a persisted pending write and clears it on request', async () => {
    seedPending()
    render(<PendingWriteNotice />)
    expect(await screen.findByText(/yang belum pasti tersimpan/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Sudah saya cek' }))
    await waitFor(() => expect(screen.queryByText(/yang belum pasti tersimpan/i)).toBeNull())
    expect(pendingWritesSnapshot()).toHaveLength(0)
  })

  it('renders nothing when there is no pending write', () => {
    const { container } = render(<PendingWriteNotice />)
    expect(container).toBeEmptyDOMElement()
  })
})
