import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import ProjectPresensiPanel from './ProjectPresensiPanel'
import ProjectTransactionsWorkspace from './ProjectTransactionsWorkspace'
import { seedFinanceWorkspace } from './financeWorkspace'

const records = [
  {
    id: 'prs-1', employee_id: 'pegawai-1', employee_name: 'Pegawai 1', project_id: 'p26-griya', project_name: 'Griya Wellness Center',
    check_in: { id: 'evt-in', occurred_at: '2026-10-31T01:00:00Z', latitude: -6.2, longitude: 106.816666, accuracy_m: 12, photo_url: '/admin/api/presensi-photo.php?id=evt-in' },
    check_out: { id: 'evt-out', occurred_at: '2026-10-31T09:15:00Z', latitude: -7.79558, longitude: 110.36949, accuracy_m: 9, photo_url: '/admin/api/presensi-photo.php?id=evt-out' },
    status: 'completed', duration_minutes: 495,
  },
  {
    id: 'prs-2', employee_id: 'pegawai-2', employee_name: 'Pegawai 2', project_id: 'p26-griya', project_name: 'Griya Wellness Center',
    check_in: { id: 'evt-in-2', occurred_at: '2026-10-31T02:00:00Z', latitude: -7.354647, longitude: 112.782624, accuracy_m: 8, photo_url: '/admin/api/presensi-photo.php?id=evt-in-2' },
    check_out: null, status: 'active', duration_minutes: null,
  },
]

describe('project presensi detail', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ version: 'presensi.admin.v1', records }) }))
  })
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  function renderWorkspace() {
    const workspace = seedFinanceWorkspace()
    const project = workspace.projects.find((item) => item.id === 'p26-griya')!
    render(<ProjectTransactionsWorkspace workspace={workspace} project={project} onBack={vi.fn()} onAdd={vi.fn()} onEdit={vi.fn()} onDelete={vi.fn()} onComplete={vi.fn()} onReactivate={vi.fn()} />)
  }

  it('defaults to Transaksi and switches to project-scoped Presensi', async () => {
    renderWorkspace()
    expect(screen.getByRole('tab', { name: 'Transaksi', selected: true })).toBeTruthy()
    expect(screen.queryByText('Pegawai 1')).toBeNull()

    const transactionTab = screen.getByRole('tab', { name: 'Transaksi' })
    transactionTab.focus()
    fireEvent.keyDown(transactionTab, { key: 'ArrowRight' })
    expect(screen.getByRole('tab', { name: 'Presensi', selected: true })).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Presensi' }))
    await waitFor(() => expect(screen.getByText('Pegawai 1')).toBeTruthy())
    expect(screen.getByText('Pegawai 2')).toBeTruthy()
    expect(screen.getAllByText('Selesai').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Sedang bekerja').length).toBeGreaterThan(0)
    expect(screen.getByText('8 jam 15 menit')).toBeTruthy()
    expect(fetch).toHaveBeenCalledWith('/admin/api/presensi.php?project_id=p26-griya', expect.objectContaining({ credentials: 'same-origin', cache: 'no-store' }))
  })

  it('shows Indonesian WhatsApp delivery badges and non-zero attempt counts', async () => {
    const deliveryRecords = [
      {
        ...records[0],
        id: 'prs-delivery-1',
        check_in: { ...records[0].check_in, whatsapp_delivery: { status: 'sent', attempts: 1 } },
        check_out: { ...records[0].check_out, whatsapp_delivery: { status: 'failed', attempts: 3, last_error: 'secret-error', provider_message_id: 'secret-id' } },
      },
      {
        ...records[0],
        id: 'prs-delivery-2',
        check_in: { ...records[0].check_in, id: 'evt-pending', whatsapp_delivery: { status: 'pending', attempts: 0 } },
        check_out: { ...records[0].check_out, id: 'evt-unknown', whatsapp_delivery: { status: 'unknown', attempts: 2 } },
      },
    ]
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ version: 'presensi.admin.v1', records: deliveryRecords }),
    } as Response)

    render(<ProjectPresensiPanel project={{ id: 'p26-griya', name: 'Griya Wellness Center' }} />)

    expect(await screen.findByLabelText('Status WhatsApp Check-in: Terkirim')).toBeTruthy()
    expect(screen.getByLabelText('Status WhatsApp Check-out: Gagal')).toBeTruthy()
    expect(screen.getByLabelText('Status WhatsApp Check-in: Menunggu')).toBeTruthy()
    expect(screen.getByLabelText('Status WhatsApp Check-out: Belum diketahui')).toBeTruthy()
    expect(screen.getByText('1 percobaan pengiriman')).toBeTruthy()
    expect(screen.getByText('3 percobaan pengiriman')).toBeTruthy()
    expect(screen.getByText('2 percobaan pengiriman')).toBeTruthy()
    expect(screen.queryByText('0 percobaan pengiriman')).toBeNull()
    expect(screen.queryByText('secret-error')).toBeNull()
    expect(screen.queryByText('secret-id')).toBeNull()
  })

  it('shows legacy delivery metadata as unknown without a fabricated retry count', async () => {
    render(<ProjectPresensiPanel project={{ id: 'p26-griya', name: 'Griya Wellness Center' }} />)

    await waitFor(() => expect(screen.getAllByLabelText(/Status WhatsApp .+: Belum diketahui/)).toHaveLength(3))
    expect(screen.queryByText(/percobaan pengiriman/)).toBeNull()
  })

  it('shows paired selfie, location evidence, filters, and safe failure state', async () => {
    renderWorkspace()
    fireEvent.click(screen.getByRole('tab', { name: 'Presensi' }))
    await waitFor(() => expect(screen.getByRole('img', { name: 'Selfie check-in Pegawai 1' })).toBeTruthy())
    expect(screen.getByRole('img', { name: 'Selfie check-out Pegawai 1' })).toBeTruthy()
    for (const [label, photo] of [['Check-in', records[0].check_in], ['Check-out', records[0].check_out]] as const) {
      const link = screen.getByRole('link', { name: `Buka foto ${label} Pegawai 1 di tab baru` })
      expect(link.getAttribute('href')).toBe(photo?.photo_url)
      expect(link.getAttribute('target')).toBe('_blank')
      expect(link.getAttribute('rel')).toBe('noreferrer')
    }
    expect(screen.queryByRole('link', { name: /Buka foto Check-out Pegawai 2/ })).toBeNull()
    expect(screen.getByRole('link', { name: 'Buka lokasi Check-in Pegawai 1 di peta' }).getAttribute('href')).toBe('https://www.google.com/maps?q=-6.2%2C106.816666')
    expect(screen.getByText('-6.200000, 106.816666')).toBeTruthy()
    expect(screen.getByText('Akurasi GPS ±12 m')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Cari presensi'), { target: { value: 'Pegawai 2' } })
    expect(screen.queryByText('Pegawai 1')).toBeNull()
    expect(screen.getByText('Pegawai 2')).toBeTruthy()
  })

  it('keeps the empty-state title and guidance visually separated', async () => {
    vi.mocked(fetch).mockResolvedValueOnce({ ok: true, json: async () => ({ version: 'presensi.admin.v1', records: [] }) } as Response)
    renderWorkspace()
    fireEvent.click(screen.getByRole('tab', { name: 'Presensi' }))
    const title = await screen.findByText('Belum ada presensi untuk Griya Wellness Center')
    expect(title.parentElement?.querySelector('span')?.textContent).toBe('Check-in pegawai akan muncul di sini.')
    expect(screen.getByRole('link', { name: 'Buka halaman presensi pegawai' })).toBeTruthy()
  })

  it('does not leak stale data when the admin endpoint fails', async () => {
    vi.mocked(fetch).mockResolvedValueOnce({ ok: false, status: 503 } as Response)
    renderWorkspace()
    fireEvent.click(screen.getByRole('tab', { name: 'Presensi' }))
    await waitFor(() => expect(screen.getByText('Data presensi belum dapat dimuat.')).toBeTruthy())
    expect(screen.queryByText('Pegawai 1')).toBeNull()
  })

  it.each([
    { latitude: null, longitude: null },
    { latitude: 91, longitude: 112.75 },
    { latitude: -7.25, longitude: 181 },
  ])('does not expose missing or out-of-range coordinates as a real location', async (coordinates) => {
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        version: 'presensi.admin.v1',
        records: [{ ...records[1], check_in: { ...records[1].check_in, ...coordinates } }],
      }),
    } as Response)
    renderWorkspace()
    fireEvent.click(screen.getByRole('tab', { name: 'Presensi' }))
    await waitFor(() => expect(screen.getByText('Lokasi tidak tersedia pada data lama.')).toBeTruthy())
    expect(screen.queryByText('0.000000, 0.000000')).toBeNull()
    expect(screen.queryByRole('link', { name: /Buka lokasi/ })).toBeNull()
  })

  it('retries a failed request in context without reloading the page', async () => {
    vi.mocked(fetch).mockReset()
      .mockResolvedValueOnce({ ok: false, status: 503 } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ version: 'presensi.admin.v1', records }) } as Response)
    renderWorkspace()
    fireEvent.click(screen.getByRole('tab', { name: 'Presensi' }))
    await screen.findByText('Data presensi belum dapat dimuat.')
    fireEvent.click(screen.getByRole('button', { name: 'Coba lagi' }))
    await screen.findByText('Pegawai 1')
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('refreshes live presensi and distinguishes no search results from no data', async () => {
    vi.mocked(fetch).mockReset()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ version: 'presensi.admin.v1', records: [records[0]] }) } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ version: 'presensi.admin.v1', records }) } as Response)
    renderWorkspace()
    fireEvent.click(screen.getByRole('tab', { name: 'Presensi' }))
    await screen.findByText('Pegawai 1')
    fireEvent.click(screen.getByRole('button', { name: 'Perbarui presensi' }))
    await screen.findByText('Pegawai 2')
    fireEvent.change(screen.getByLabelText('Cari presensi'), { target: { value: 'tidak-ada' } })
    expect(screen.getByText('Tidak ada presensi yang cocok dengan pencarian.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Hapus pencarian' }))
    expect(screen.getByText('Pegawai 1')).toBeTruthy()
  })

  it('refreshes presensi when the presenter returns to the dashboard window', async () => {
    vi.mocked(fetch).mockReset()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ version: 'presensi.admin.v1', records: [records[0]] }) } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ version: 'presensi.admin.v1', records }) } as Response)
    renderWorkspace()
    fireEvent.click(screen.getByRole('tab', { name: 'Presensi' }))
    await screen.findByText('Pegawai 1')
    expect(screen.queryByText('Pegawai 2')).toBeNull()
    fireEvent.focus(window)
    await screen.findByText('Pegawai 2')
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('announces loading and gives an actionable link for a truly empty project', async () => {
    vi.mocked(fetch).mockResolvedValueOnce({ ok: true, json: async () => ({ version: 'presensi.admin.v1', records: [] }) } as Response)
    renderWorkspace()
    fireEvent.click(screen.getByRole('tab', { name: 'Presensi' }))
    expect(screen.getByRole('status').getAttribute('aria-live')).toBe('polite')
    const link = await screen.findByRole('link', { name: 'Buka halaman presensi pegawai' })
    expect(link.getAttribute('href')).toBe('/absen/presensi/')
  })
})
