import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import ProjectPresensiPanel from './ProjectPresensiPanel'
import ProjectTransactionsWorkspace from './ProjectTransactionsWorkspace'
import { seedFinanceWorkspace } from './financeWorkspace'
import { drawPresensiPoster } from './presensiPoster'

// jsdom cannot draw on a canvas or load images; the drawing itself is checked in a real browser.
vi.mock('./presensiPoster', async (importOriginal) => ({
  ...await importOriginal<typeof import('./presensiPoster')>(),
  drawPresensiPoster: vi.fn().mockResolvedValue(undefined),
}))

const pdf = vi.hoisted(() => ({ addImage: vi.fn(), save: vi.fn() }))
vi.mock('jspdf', () => ({ jsPDF: vi.fn(function () { return pdf }) }))

vi.mock('qrcode.react', async () => {
  const React = await import('react')
  return {
    QRCodeCanvas: React.forwardRef<HTMLCanvasElement, { size: number; title?: string; value: string; style?: import('react').CSSProperties }>(
      ({ size, title, value, style }, ref) => <canvas ref={ref} width={size} height={size} style={{ width: size, height: size, ...style }} title={title} data-value={value} />,
    ),
  }
})

const todayInJakarta = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())

const records = [
  {
    id: 'prs-1', employee_id: 'pegawai-1', employee_name: 'Pegawai 1', project_id: 'p26-griya', project_name: 'Griya Wellness Center',
    check_in: { id: 'evt-in', occurred_at: `${todayInJakarta}T01:00:00Z`, latitude: -6.2, longitude: 106.816666, accuracy_m: 12, photo_url: '/admin/api/presensi-photo.php?id=evt-in' },
    check_out: { id: 'evt-out', occurred_at: `${todayInJakarta}T09:15:00Z`, latitude: -7.79558, longitude: 110.36949, accuracy_m: 9, photo_url: '/admin/api/presensi-photo.php?id=evt-out' },
    status: 'completed', duration_minutes: 495,
  },
  {
    id: 'prs-2', employee_id: 'pegawai-2', employee_name: 'Pegawai 2', project_id: 'p26-griya', project_name: 'Griya Wellness Center',
    check_in: { id: 'evt-in-2', occurred_at: `${todayInJakarta}T02:00:00Z`, latitude: -7.354647, longitude: 112.782624, accuracy_m: 8, photo_url: '/admin/api/presensi-photo.php?id=evt-in-2' },
    check_out: null, status: 'active', duration_minutes: null,
  },
]

describe('project presensi detail', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ version: 'presensi.admin.v1', records }) }))
  })
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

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
    expect(screen.getAllByText('8 jam 15 menit').length).toBeGreaterThan(0)
    expect(fetch).toHaveBeenCalledWith('/admin/api/presensi.php?project_id=p26-griya', expect.objectContaining({ credentials: 'same-origin', cache: 'no-store' }))
  })

  it('opens a project QR poster for its company and downloads it as image or PDF', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,cWEtcXI=')
    let downloadedName = ''
    let downloadedData = ''
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloadedName = this.download
      downloadedData = this.href
    })
    renderWorkspace()
    fireEvent.click(screen.getByRole('button', { name: 'QR Presensi' }))
    const dialog = await screen.findByRole('dialog', { name: 'QR Presensi Project' })
    const project = seedFinanceWorkspace().projects.find((item) => item.id === 'p26-griya')!
    const poster = screen.getByRole('img', { name: `Poster QR presensi ${project.name}` })
    const qr = dialog.querySelector<HTMLCanvasElement>('canvas[data-value]')!
    expect(qr.dataset.value).toBe(`${window.location.origin}/presensi/?project_id=p26-griya`)
    expect(dialog.textContent).toContain(`${window.location.origin}/presensi/?project_id=p26-griya`)
    expect(drawPresensiPoster).toHaveBeenCalledWith(poster, qr, { company: project.company, projectName: project.name })

    const imageButton = screen.getByRole('button', { name: 'Unduh gambar' }) as HTMLButtonElement
    await waitFor(() => expect(imageButton.disabled).toBe(false))
    fireEvent.click(imageButton)
    expect(downloadedName).toBe('qr-presensi-griya-wellness-center.png')
    expect(downloadedData).toContain('data:image/png;base64,cWEtcXI=')

    fireEvent.click(screen.getByRole('button', { name: 'Unduh PDF' }))
    await waitFor(() => expect(pdf.save).toHaveBeenCalledWith('qr-presensi-griya-wellness-center.pdf'))
    expect(pdf.addImage).toHaveBeenCalledWith('data:image/png;base64,cWEtcXI=', 'JPEG', 0, 0, 210, 297)
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'QR Presensi Project' })).toBeNull()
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

  it('uses the live fallback when an older record has no selfie URL', async () => {
    const recordWithoutPhoto = { ...records[0], check_in: { ...records[0].check_in, photo_url: '' } }
    vi.mocked(fetch).mockResolvedValueOnce({ ok: true, json: async () => ({ version: 'presensi.admin.v1', records: [recordWithoutPhoto] }) } as Response)
    render(<ProjectPresensiPanel project={{ id: 'p26-griya', name: 'Griya Wellness Center' }} />)

    await screen.findByText('Pegawai 1')
    expect(screen.getByRole('img', { name: 'Foto tidak tersedia' })).toBeTruthy()
    expect(screen.queryByRole('img', { name: 'Selfie check-in Pegawai 1' })).toBeNull()
  })

  it('replaces a failed protected photo request with an accessible placeholder', async () => {
    render(<ProjectPresensiPanel project={{ id: 'p26-griya', name: 'Griya Wellness Center' }} />)

    const image = await screen.findByRole('img', { name: 'Selfie check-in Pegawai 1' })
    fireEvent.error(image)
    expect(screen.getByRole('img', { name: 'Foto tidak tersedia' })).toBeTruthy()
    expect(screen.queryByRole('img', { name: 'Selfie check-in Pegawai 1' })).toBeNull()
  })

  it('defaults to production all-history behavior and keeps overnight active sessions visible today', async () => {
    const nightSession = {
      ...records[0], id: 'prs-night', employee_id: 'pegawai-malam', employee_name: 'Pegawai Malam',
      check_in: { ...records[0].check_in, id: 'evt-night-in', occurred_at: `${todayInJakarta}T10:00:00Z` },
      check_out: { ...records[0].check_out, id: 'evt-night-out', occurred_at: `${todayInJakarta}T17:00:00Z` },
      duration_minutes: 420,
    }
    const historySession = { ...records[0], id: 'prs-history', employee_id: 'pegawai-lama', employee_name: 'Pegawai Riwayat', check_in: { ...records[0].check_in, id: 'evt-history', occurred_at: '2020-01-01T01:00:00Z' }, check_out: { ...records[0].check_out, id: 'evt-history-out', occurred_at: '2020-01-01T09:15:00Z' } }
    const yesterdayInJakarta = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() - 24 * 60 * 60 * 1000))
    const overnightActiveSession = {
      ...records[1], id: 'prs-overnight', employee_id: 'pegawai-aktif-malam', employee_name: 'Pegawai Aktif Malam',
      check_in: { ...records[1].check_in, id: 'evt-overnight', occurred_at: `${yesterdayInJakarta}T15:00:00Z` },
    }
    vi.mocked(fetch).mockResolvedValueOnce({ ok: true, json: async () => ({ version: 'presensi.admin.v1', records: [nightSession, historySession, overnightActiveSession] }) } as Response)
    render(<ProjectPresensiPanel project={{ id: 'p26-griya', name: 'Griya Wellness Center' }} />)

    expect(await screen.findByText('Pegawai Malam')).toBeTruthy()
    expect(screen.getByText('Pegawai Riwayat')).toBeTruthy()
    expect(screen.getByText('Pegawai Aktif Malam')).toBeTruthy()
    const period = screen.getByLabelText('Rentang tanggal presensi') as HTMLSelectElement
    expect(period.value).toBe('all')
    fireEvent.change(period, { target: { value: 'today' } })
    expect(screen.getByText('Pegawai Aktif Malam')).toBeTruthy()
    expect(screen.getAllByText('7 jam').length).toBeGreaterThan(0)
    expect(screen.queryByText('Pegawai Riwayat')).toBeNull()
  })

  it('keeps the empty-state title and guidance visually separated', async () => {
    vi.mocked(fetch).mockResolvedValueOnce({ ok: true, json: async () => ({ version: 'presensi.admin.v1', records: [] }) } as Response)
    renderWorkspace()
    fireEvent.click(screen.getByRole('tab', { name: 'Presensi' }))
    const title = await screen.findByText('Belum ada presensi untuk Griya Wellness Center')
    expect(title.parentElement?.querySelector('span')?.textContent).toBe('Presensi pegawai muncul di sini.')
    expect(screen.getByRole('link', { name: 'Buka halaman presensi pegawai' })).toBeTruthy()
  })

  it('does not leak stale data when the admin endpoint fails', async () => {
    vi.mocked(fetch).mockResolvedValueOnce({ ok: false, status: 503 } as Response)
    renderWorkspace()
    fireEvent.click(screen.getByRole('tab', { name: 'Presensi' }))
    await waitFor(() => expect(screen.getByText('Presensi belum bisa dimuat.')).toBeTruthy())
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
    await waitFor(() => expect(screen.getByText('Data lama tidak punya lokasi.')).toBeTruthy())
    expect(screen.queryByText('0.000000, 0.000000')).toBeNull()
    expect(screen.queryByRole('link', { name: /Buka lokasi/ })).toBeNull()
  })

  it('retries a failed request in context without reloading the page', async () => {
    vi.mocked(fetch).mockReset()
      .mockResolvedValueOnce({ ok: false, status: 503 } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ version: 'presensi.admin.v1', records }) } as Response)
    renderWorkspace()
    fireEvent.click(screen.getByRole('tab', { name: 'Presensi' }))
    await screen.findByText('Presensi belum bisa dimuat.')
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
    expect(screen.getByText('Tidak ada presensi yang cocok.')).toBeTruthy()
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
    expect(link.getAttribute('href')).toBe('/presensi/')
  })
})
