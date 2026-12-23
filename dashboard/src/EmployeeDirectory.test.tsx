import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { NotificationProvider } from './Notifications'
import EmployeeDirectory from './EmployeeDirectory'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const row = { id: 'test-id', name: 'Operator Uji', active: true, revision: '0' }
const directory = { version: 'presensi.employees.v1', employees: [row], csrf: 'test-form' }
const response = (data: object, ok = true) => ({ ok, json: async () => data })

it('opens attendance history using the stable employee identity', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(directory)))
  const open = vi.fn()
  render(<EmployeeDirectory onShowHistory={open} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Lihat riwayat Operator Uji' }))
  expect(open).toHaveBeenCalledWith('test-id', 'Operator Uji')
})

it('waits for the server before changing access and shows a conflict without dropping the row', async () => {
  const request = vi.fn().mockResolvedValueOnce(response(directory))
    .mockResolvedValueOnce(response({ error: { message: 'Akun sudah berubah.' } }, false))
  vi.stubGlobal('fetch', request)
  render(<EmployeeDirectory />)
  fireEvent.click(await screen.findByRole('button', { name: 'Nonaktifkan Operator Uji' }))
  fireEvent.click(within(screen.getByRole('dialog')).getByText('Nonaktifkan'))
  expect(await screen.findByRole('alert')).toHaveTextContent('Akun sudah berubah.')
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ action: 'disable', id: 'test-id', revision: '0' })
  expect(request.mock.calls[1][1].headers['X-CSRF-Token']).toBe('test-form')
  fireEvent.click(screen.getByText('Batal'))
  expect(screen.getByText('Operator Uji')).toBeInTheDocument()
})

it('shows retry after a failed read and never creates a local fallback', async () => {
  const request = vi.fn().mockRejectedValueOnce(new TypeError()).mockResolvedValueOnce(response(directory))
  vi.stubGlobal('fetch', request)
  render(<EmployeeDirectory />)
  await screen.findByRole('alert')
  expect(screen.getByText('Tambah karyawan')).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Muat ulang daftar karyawan' }))
  expect(await screen.findByText('Operator Uji')).toBeInTheDocument()
})

it('creates a worker account with only the registered name', async () => {
  const created = { ...row, id: 'new-worker', name: 'Anton', active: true, revision: '1' }
  const request = vi.fn().mockResolvedValueOnce(response(directory)).mockResolvedValueOnce(response({
    version: 'presensi.employees.v1', employees: [created], csrf: 'test-form',
  }))
  vi.stubGlobal('fetch', request)
  render(<NotificationProvider><EmployeeDirectory /></NotificationProvider>)
  fireEvent.click(await screen.findByRole('button', { name: 'Tambah karyawan' }))
  const dialog = screen.getByRole('dialog')
  fireEvent.change(within(dialog).getByLabelText('Nama karyawan'), { target: { value: 'Anton' } })
  expect(within(dialog).queryByText(/Kode pegawai|PIN/)).toBeNull()
  fireEvent.click(within(dialog).getByRole('button', { name: 'Simpan karyawan' }))
  expect(await screen.findByRole('status')).toHaveTextContent('Anton — Akun berhasil dibuat.')
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ action: 'create', name: 'Anton' })
})
