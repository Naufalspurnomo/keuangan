import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import PresensiWorkspace from './PresensiWorkspace'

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

  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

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
    const project = screen.getByLabelText('Filter tujuan spesifik')
    fireEvent.change(project, { target: { value: 'project-a' } })
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes('destination_id=project-a'))).toBe(true))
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
    fireEvent.click(screen.getByRole('button', { name: 'Perlu diperiksa' }))
    expect(screen.getByText(/Tidak ada sesi yang cocok/)).toBeTruthy()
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
    expect(await screen.findByText('Belum ada presensi untuk filter ini.')).toBeTruthy()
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

  it('deletes a session through the authoritative endpoint and disables the action while pending', async () => {
    const deleteResponse = deferred<Response>()
    vi.stubGlobal('confirm', vi.fn(() => true))
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).includes('presensi-delete.php')) return deleteResponse.promise
      return {
        ok: true,
        json: async () => ({
          version: 'presensi.admin.feed.v1', records, summary: { total: 2, active: 1, completed: 1 },
          pagination: { limit: 50, offset: 0, next_offset: null },
        }),
      }
    })
    render(<PresensiWorkspace csrfToken="csrf-token-123456789" />)
    expect(await screen.findByText('Anton')).toBeTruthy()
    const deleteButton = screen.getAllByRole('button', { name: 'Hapus sesi' })[0]

    fireEvent.click(deleteButton)
    expect(fetchMock).toHaveBeenCalledWith('/admin/api/presensi-delete.php', expect.objectContaining({
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: expect.objectContaining({ 'X-CSRF-Token': 'csrf-token-123456789', 'Content-Type': 'application/json' }),
      body: JSON.stringify({ pair_id: 'prs-office' }),
    }))
    expect(screen.getByRole('button', { name: 'Menghapus…' })).toBeDisabled()

    deleteResponse.resolve({ ok: true, json: async () => ({ pair_id: 'prs-office' }) } as Response)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Hapus sesi' })).toBeTruthy())
    expect(vi.mocked(window.confirm)).toHaveBeenCalledWith('Hapus sesi presensi Anton secara permanen?')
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
