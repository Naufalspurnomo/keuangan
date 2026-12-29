import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import PresensiWorkspace from './PresensiWorkspace'
import { NotificationProvider } from './Notifications'

const today = new Date().toISOString()
const evidence = {
  id: 'evt-office-in', occurred_at: today, latitude: -6.2, longitude: 106.8, accuracy_m: 12,
  photo_url: '/admin/api/presensi-photo.php?id=evt-office-in', whatsapp_delivery: { status: 'sent', attempts: 1 },
}
const records = [
  {
    id: 'prs-office', employee_id: 'anton', employee_name: 'Anton',
    destination_type: 'office', destination_id: 'office', destination_name: 'Kantor',
    project_id: null, project_name: null, check_in: evidence, check_out: null,
    status: 'active', duration_minutes: null,
  },
  {
    id: 'prs-project', employee_id: 'rani', employee_name: 'Rani',
    destination_type: 'project', destination_id: 'project-a', destination_name: 'Mural Holla Bandung',
    project_id: 'project-a', project_name: 'Mural Holla Bandung', check_in: evidence,
    check_out: { ...evidence, id: 'evt-project-out' }, status: 'completed', duration_minutes: 240,
  },
]

describe('global presensi workspace', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    fetchMock.mockReset()
    fetchMock.mockImplementation(async (url: string) => {
      const destination = new URL(url, 'http://localhost').searchParams.get('destination')
      const visibleRecords = destination === 'office' ? records.filter((record) => record.destination_type === 'office') : records
      return {
        ok: true,
        json: async () => ({
        version: 'presensi.admin.feed.v1', records: visibleRecords,
        summary: { total: 2, active: 1, completed: 1 },
        pagination: { limit: 50, offset: 0, next_offset: null },
        }),
      }
    })
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/') })

  it('filters by exact employee and destination identities', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      const params = new URL(url, 'http://localhost').searchParams
      return { ok: true, json: async () => ({
        version: 'presensi.admin.feed.v1', records: params.get('employee_id') === 'rani' ? [records[1]] : records,
        summary: { total: params.get('employee_id') === 'rani' ? 1 : 2, active: 1, completed: 1,
          employees: [{ id: 'rani', name: 'Rani', sessions: 1, days: 1, destinations: 1, minutes: 60 }],
          destinations: [{ destination_id: 'project-a', destination_type: 'project', name: 'Mural Holla Bandung', sessions: 1, minutes: 60, people: 1 }] },
        pagination: { limit: 50, offset: 0, next_offset: null },
      }) }
    })
    render(<PresensiWorkspace />)
    await screen.findByText('Anton')
    const employee = screen.getByLabelText('Filter karyawan')
    fireEvent.focus(employee)
    await screen.findByRole('option', { name: 'Rani' })
    fireEvent.change(employee, { target: { value: 'rani' } })
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes('employee_id=rani'))).toBe(true))
    const project = screen.getByLabelText('Pilih Project atau Kantor')
    fireEvent.change(project, { target: { value: 'project-a' } })
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes('destination_id=project-a'))).toBe(true))
  })

  it('opens the office QR that preselects Kantor', async () => {
    render(<NotificationProvider><PresensiWorkspace localProjects={[]} /></NotificationProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'QR Kantor' }))
    const dialog = await screen.findByRole('dialog', { name: 'QR Presensi Kantor' })
    expect(dialog.textContent).toContain(`${window.location.origin}/presensi/?destination=office`)
    expect(screen.getByRole('img', { name: 'Poster QR presensi Kantor' }).getAttribute('data-brand')).toBe('holla')
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'QR Presensi Kantor' })).toBeNull()
  })

  it('preserves the employee directory after switching back to the attendance feed', () => {
    render(<PresensiWorkspace localProjects={[]} />)

    expect(screen.queryByRole('heading', { name: 'Karyawan' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Karyawan' }))
    fireEvent.change(screen.getByLabelText('Cari nama karyawan'), { target: { value: 'Ari' } })
    expect(screen.getByDisplayValue('Ari')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Presensi harian' }))
    expect(screen.queryByRole('heading', { name: 'Karyawan' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Karyawan' }))

    expect(screen.getByDisplayValue('Ari')).toBeTruthy()
  })

  it('reads the employee view from hash parameters and preserves unrelated parameters', () => {
    window.history.replaceState(null, '', '#presensi?source=deep-link&view=karyawan')
    render(<PresensiWorkspace localProjects={[]} />)

    expect(screen.getByRole('heading', { name: 'Karyawan' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Presensi harian' }))
    expect(window.location.hash).toBe('#presensi?source=deep-link')
    fireEvent.click(screen.getByRole('button', { name: 'Karyawan' }))
    expect(window.location.hash).toBe('#presensi?source=deep-link&view=karyawan')
  })

  it('isolates a portaled employee dialog while preserving its nested view', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ version: 'presensi.employees.v1', employees: [], csrf: 'employee-csrf' }),
    })
    render(<NotificationProvider><PresensiWorkspace localProjects={[]} csrfToken="csrf-token-123456789" /></NotificationProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Karyawan' }))
    await screen.findByRole('heading', { name: 'Karyawan' })
    fireEvent.click(screen.getByRole('button', { name: 'Tambah karyawan' }))
    expect(screen.getByRole('dialog', { name: 'Tambah karyawan' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Presensi harian' }))

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Tambah karyawan' })).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Karyawan' }))
    expect(screen.getByRole('dialog', { name: 'Tambah karyawan' })).toBeTruthy()
  })

  it('keeps the session open when returning from evidence and retains the status filter on refresh', async () => {
    render(<PresensiWorkspace />)
    const row = (await screen.findByText('Anton')).closest('details')!
    fireEvent.click(screen.getByRole('button', { name: 'Belum pulang' }))
    expect(screen.queryByText('Rani')).toBeNull()
    row.open = true
    fireEvent.focus(window)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(row.open).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Perbarui presensi' }))
    expect(await screen.findByText('Anton')).toBeTruthy()
    expect(screen.queryByText('Rani')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Perhatian' }))
    expect(screen.getByText(/Tidak ada presensi yang cocok/)).toBeTruthy()
  })

  it('loads both office and project records, then scopes the feed to Kantor', async () => {
    render(<PresensiWorkspace />)

    expect(await screen.findByText('Anton')).toBeTruthy()
    expect(screen.getByText('Rani')).toBeTruthy()
    expect(fetchMock).toHaveBeenCalledWith(
      '/admin/api/presensi-all.php?destination=all&period=today&limit=50&offset=0',
      expect.objectContaining({ credentials: 'same-origin', cache: 'no-store' }),
    )

    fireEvent.change(screen.getByLabelText('Tujuan presensi'), { target: { value: 'office' } })
    await waitFor(() => expect(fetchMock).toHaveBeenLastCalledWith(
      '/admin/api/presensi-all.php?destination=office&period=today&limit=50&offset=0',
      expect.objectContaining({ credentials: 'same-origin', cache: 'no-store' }),
    ))
    await waitFor(() => expect(screen.queryByText('Rani')).toBeNull())
    expect(screen.getByText('Data presensi terbaru')).toBeTruthy()
  })

  it('reports feed failures and recovers into a clear empty state', async () => {
    fetchMock.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        version: 'presensi.admin.feed.v1', records: [],
        summary: { total: 0, active: 0, completed: 0 },
        pagination: { limit: 50, offset: 0, next_offset: null },
      }),
    })
    render(<PresensiWorkspace />)

    expect(await screen.findByRole('alert')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Coba lagi' }))
    expect(await screen.findByText('Belum ada presensi.')).toBeTruthy()
    expect(screen.getByText('Data presensi terbaru')).toBeTruthy()
  })

  it('loads the next bounded page without replacing prior records', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      const offset = new URL(url, 'http://localhost').searchParams.get('offset')
      return {
        ok: true,
        json: async () => ({
          version: 'presensi.admin.feed.v1', records: offset === '50' ? [records[1]] : [records[0]],
          summary: { total: 51, active: 1, completed: 50 },
          pagination: { limit: 50, offset: Number(offset), next_offset: offset === '50' ? null : 50 },
        }),
      }
    })
    render(<PresensiWorkspace />)
    expect(await screen.findByText('Anton')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Muat berikutnya · 50 tersisa' }))
    expect(await screen.findByText('Rani')).toBeTruthy()
    expect(screen.getByText('Anton')).toBeTruthy()
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/admin/api/presensi-all.php?destination=all&period=today&limit=50&offset=50',
      expect.objectContaining({ credentials: 'same-origin', cache: 'no-store' }),
    )
  })

  it('deletes a session through the authoritative endpoint after dialog confirmation and disables the action while pending', async () => {
    const deleteResponse = deferred<Response>()
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).includes('presensi-delete.php')) return deleteResponse.promise
      return {
        ok: true,
        json: async () => ({
          version: 'presensi.admin.feed.v1', records, summary: { total: 2, active: 1, completed: 1 },
          pagination: { limit: 50, offset: 0, next_offset: null },
        }),
      }
    })
    render(<NotificationProvider><PresensiWorkspace csrfToken="csrf-token-123456789" /></NotificationProvider>)
    expect(await screen.findByText('Anton')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: 'Hapus presensi' })[0])

    const dialog = screen.getByRole('alertdialog', { name: 'Hapus presensi ini?' })
    expect(within(dialog).getByText('Anton')).toBeTruthy()
    expect(within(dialog).getByText(new Intl.DateTimeFormat('id-ID', {
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Jakarta',
    }).format(new Date(evidence.occurred_at)))).toBeTruthy()
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('presensi-delete.php'))).toBe(false)

    fireEvent.click(within(dialog).getByRole('button', { name: 'Hapus presensi' }))
    expect(fetchMock).toHaveBeenCalledWith('/admin/api/presensi-delete.php', expect.objectContaining({
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: expect.objectContaining({ 'X-CSRF-Token': 'csrf-token-123456789', 'Content-Type': 'application/json' }),
      body: JSON.stringify({ pair_id: 'prs-office' }),
    }))
    expect(within(dialog).getByRole('button', { name: 'Menghapus…' })).toBeDisabled()

    deleteResponse.resolve({ ok: true, json: async () => ({ pair_id: 'prs-office' }) } as Response)
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(await screen.findByText('Presensi Anton dihapus.')).toBeTruthy()
  })

  it('cancels attendance deletion safely with focus on Batal', async () => {
    render(<NotificationProvider><PresensiWorkspace csrfToken="csrf-token-123456789" /></NotificationProvider>)
    expect(await screen.findByText('Anton')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: 'Hapus presensi' })[0])

    const dialog = screen.getByRole('alertdialog', { name: 'Hapus presensi ini?' })
    const cancel = within(dialog).getByRole('button', { name: 'Batal' })
    await waitFor(() => expect(cancel).toHaveFocus())
    fireEvent.click(cancel)

    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('presensi-delete.php'))).toBe(false)
  })

  it('shows an error toast when deleting a session fails and keeps the dialog open', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).includes('presensi-delete.php')) return {
        ok: false,
        json: async () => ({ error: { message: 'Sesi presensi sedang dipakai.' } }),
      }
      return {
        ok: true,
        json: async () => ({
          version: 'presensi.admin.feed.v1', records, summary: { total: 2, active: 1, completed: 1 },
          pagination: { limit: 50, offset: 0, next_offset: null },
        }),
      }
    })
    render(<NotificationProvider><PresensiWorkspace csrfToken="csrf-token-123456789" /></NotificationProvider>)
    expect(await screen.findByText('Anton')).toBeTruthy()

    fireEvent.click(screen.getAllByRole('button', { name: 'Hapus presensi' })[0])
    const dialog = screen.getByRole('alertdialog', { name: 'Hapus presensi ini?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Hapus presensi' }))

    expect(await screen.findByText('Sesi presensi sedang dipakai.', { selector: '.app-notification p' })).toBeTruthy()
    expect(screen.getByRole('alertdialog', { name: 'Hapus presensi ini?' })).toBeTruthy()
  })

  it('does not toast automatic load success', async () => {
    const { container } = render(<NotificationProvider><PresensiWorkspace /></NotificationProvider>)
    expect(await screen.findByText('Anton')).toBeTruthy()
    expect(container.querySelector('.app-notification')).toBeNull()
  })
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}
