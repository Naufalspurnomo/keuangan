import { StrictMode, useState } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NotificationProvider, useNotification, useNotificationError, type Notify } from './Notifications'

function Trigger() {
  const notify = useNotification()
  return <>
    <button onClick={() => notify('Berhasil.', 'success')}>Success</button>
    <button onClick={() => notify('Informasi.', 'info')}>Info</button>
    <button onClick={() => notify('Peringatan.', 'warning')}>Warning</button>
    <button onClick={() => notify('Gagal.', 'error')}>Error</button>
    <button onClick={() => notify('Tunggu.', 'success', { duration: 1_000 })}>Pause</button>
    <button onClick={() => notify('Tetap terlihat.', 'error', { persistent: true, source: 'readback' })}>Persistent</button>
    <button onClick={() => notify('Pesan sama.', 'success')}>Duplicate</button>
    <button onClick={() => notify('Validasi nama.', 'error', 'legacy-form')}>Legacy name</button>
    <button onClick={() => notify('Validasi tanggal.', 'error', 'legacy-form')}>Legacy date</button>
    <button onClick={() => notify('Sumber lama.', 'info', { source: 'modern-form' })}>Modern old</button>
    <button onClick={() => notify('Sumber baru.', 'warning', { source: 'modern-form' })}>Modern new</button>
    <button onClick={() => notify('Antrean A.', 'success')}>Queue A</button>
    <button onClick={() => notify('Antrean B.', 'success')}>Queue B</button>
    <button onClick={() => notify('Antrean C.', 'success')}>Queue C</button>
  </>
}
function ControlledError() {
  const [error, setError] = useState('')
  useNotificationError(error)
  return <><button onClick={() => setError('Periksa isian.')}>Tampilkan kesalahan</button><button onClick={() => setError('')}>Perbaiki isian</button></>
}
function Subject({ strict = false }: { strict?: boolean }) {
  const content = <NotificationProvider><Trigger /></NotificationProvider>
  return strict ? <StrictMode>{content}</StrictMode> : content
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('notifications', () => {
  it.each([
    ['Success', 'Berhasil.', 3_600],
    ['Info', 'Informasi.', 4_500],
    ['Warning', 'Peringatan.', 6_000],
    ['Error', 'Gagal.', 8_000],
  ])('expires %s after its default duration', (button, message, duration) => {
    vi.useFakeTimers()
    render(<Subject />)
    fireEvent.click(screen.getByRole('button', { name: button }))

    act(() => vi.advanceTimersByTime(duration - 1))
    expect(screen.getByText(message)).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(1))
    expect(screen.queryByText(message)).not.toBeInTheDocument()
  })

  it('pauses while hovered or focused and resumes only after both end', () => {
    vi.useFakeTimers()
    render(<Subject />)
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    const toast = screen.getByText('Tunggu.').closest('.app-notification') as HTMLElement
    const close = within(toast).getByRole('button', { name: 'Tutup notifikasi' })

    act(() => vi.advanceTimersByTime(300))
    fireEvent.mouseEnter(toast)
    fireEvent.focus(close)
    fireEvent.mouseLeave(toast)
    act(() => vi.advanceTimersByTime(2_000))
    expect(screen.getByText('Tunggu.')).toBeInTheDocument()

    fireEvent.blur(close, { relatedTarget: null })
    act(() => vi.advanceTimersByTime(699))
    expect(screen.getByText('Tunggu.')).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(1))
    expect(screen.queryByText('Tunggu.')).not.toBeInTheDocument()
  })

  it('deduplicates matching messages and replaces modern and legacy sources', () => {
    render(<Subject />)
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }))
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }))
    expect(screen.getAllByText('Pesan sama.')).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Legacy name' }))
    fireEvent.click(screen.getByRole('button', { name: 'Legacy date' }))
    expect(screen.queryByText('Validasi nama.')).not.toBeInTheDocument()
    expect(screen.getByText('Validasi tanggal.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Modern old' }))
    fireEvent.click(screen.getByRole('button', { name: 'Modern new' }))
    expect(screen.queryByText('Sumber lama.')).not.toBeInTheDocument()
    expect(screen.getByText('Sumber baru.')).toBeInTheDocument()
  })

  it('limits the stack to three and evicts the oldest non-persistent item first', () => {
    render(<Subject />)
    fireEvent.click(screen.getByRole('button', { name: 'Persistent' }))
    fireEvent.click(screen.getByRole('button', { name: 'Queue A' }))
    fireEvent.click(screen.getByRole('button', { name: 'Queue B' }))
    fireEvent.click(screen.getByRole('button', { name: 'Queue C' }))

    const region = screen.getByRole('region', { name: 'Notifikasi' })
    expect(region.querySelectorAll('.app-notification')).toHaveLength(3)
    expect(screen.getByText('Tetap terlihat.')).toBeInTheDocument()
    expect(screen.queryByText('Antrean A.')).not.toBeInTheDocument()
    expect(screen.getByText('Antrean B.')).toBeInTheDocument()
    expect(screen.getByText('Antrean C.')).toBeInTheDocument()
  })

  it('keeps persistent feedback until explicitly dismissed', () => {
    vi.useFakeTimers()
    render(<Subject />)
    fireEvent.click(screen.getByRole('button', { name: 'Persistent' }))
    act(() => vi.advanceTimersByTime(60_000))
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Tetap terlihat.')

    fireEvent.click(within(alert).getByRole('button', { name: 'Tutup notifikasi' }))
    expect(screen.queryByText('Tetap terlihat.')).not.toBeInTheDocument()
  })

  it('dismisses the focused notification with Escape', () => {
    render(<Subject />)
    fireEvent.click(screen.getByRole('button', { name: 'Warning' }))
    const alert = screen.getByRole('alert')
    const close = within(alert).getByRole('button', { name: 'Tutup notifikasi' })
    fireEvent.focus(close)
    fireEvent.keyDown(close, { key: 'Escape' })
    expect(screen.queryByText('Peringatan.')).not.toBeInTheDocument()
  })

  it('clears a controlled error when its source resolves', () => {
    render(<NotificationProvider><ControlledError /></NotificationProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Tampilkan kesalahan' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Periksa isian.')
    fireEvent.click(screen.getByRole('button', { name: 'Perbaiki isian' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('cancels timers and ignores stale notify calls after unmount', () => {
    vi.useFakeTimers()
    let staleNotify: Notify = () => undefined
    function Capture() {
      staleNotify = useNotification()
      return <button onClick={() => staleNotify('Sementara.', 'info')}>Show</button>
    }
    const view = render(<NotificationProvider><Capture /></NotificationProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Show' }))
    expect(vi.getTimerCount()).toBe(1)

    view.unmount()
    expect(vi.getTimerCount()).toBe(0)
    act(() => staleNotify('Terlambat.', 'error'))
    expect(screen.queryByText('Terlambat.')).not.toBeInTheDocument()
  })

  it('remains active after the StrictMode setup-cleanup simulation', () => {
    render(<Subject strict />)
    fireEvent.click(screen.getByRole('button', { name: 'Success' }))
    expect(screen.getByRole('status')).toHaveTextContent('Berhasil.')
  })
})
