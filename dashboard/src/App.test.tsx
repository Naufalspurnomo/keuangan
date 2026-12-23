import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import App from './App'
import { seedFinanceWorkspace } from './financeWorkspace'
import { STRESS_FIXTURE_STORAGE_KEY } from './stressFinanceFixture'
import { createLocalProjectDocumentApis } from './localProjectDocumentApi'
import { createEmptyDocumentDraft } from './projectDocuments'

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  window.history.replaceState(null, '', '/?fixture=demo')
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  vi.stubGlobal('confirm', vi.fn(() => true))
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const renderApp = () => render(<App />)
const nav = (name: string) => fireEvent.click(within(screen.getByRole('navigation', { name: 'Menu utama' })).getByRole('button', { name: new RegExp(`^${name}`) }))
const openCompanyTimeline = (company: string) => fireEvent.click(screen.getByRole('button', { name: `Lihat timeline ${company}` }))

describe('Hollawall finance workspace', () => {
  it('asks before deleting a Project transaction and keeps it when cancelled', async () => {
    const workspace = seedFinanceWorkspace()
    const row = workspace.transactions.find((item) => item.scope === 'project')!
    window.history.replaceState(null, '', `/?fixture=demo#projects?project=${row.project_id}&tab=transactions`)
    renderApp()
    fireEvent.click((await screen.findAllByRole('button', { name: `Hapus transaksi ${row.notes}` }))[0])
    let dialog = screen.getByRole('alertdialog', { name: 'Hapus transaksi?' })
    expect(within(dialog).getByText(row.notes)).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Batal' }))
    expect(JSON.parse(localStorage.getItem('hollawall-finance-demo-v3')!).transactions.some((item: { id: string }) => item.id === row.id)).toBe(true)

    fireEvent.click(screen.getAllByRole('button', { name: `Hapus transaksi ${row.notes}` })[0])
    dialog = screen.getByRole('alertdialog', { name: 'Hapus transaksi?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Hapus transaksi' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(JSON.parse(localStorage.getItem('hollawall-finance-demo-v3')!).transactions.some((item: { id: string }) => item.id === row.id)).toBe(false)
  })

  it('shows Project information before deletion and allows cancellation', () => {
    renderApp()
    nav('Project')
    const button = screen.getAllByRole('button', { name: /^Hapus / })[0]
    const label = button.getAttribute('aria-label')!
    fireEvent.click(button)
    const dialog = screen.getByRole('alertdialog', { name: 'Hapus Project?' })
    expect(within(dialog).getByText(label.replace(/^Hapus /, ''))).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Batal' }))
    expect(screen.getByRole('button', { name: label })).toBeInTheDocument()
  })

  it('shows debt details and leaves the debt intact on cancellation', () => {
    const debt = seedFinanceWorkspace().debts[0]
    renderApp()
    nav('Hutang')
    fireEvent.click(screen.getByRole('button', { name: `Hapus hutang ${debt.notes}` }))
    const dialog = screen.getByRole('alertdialog', { name: 'Hapus hutang?' })
    expect(within(dialog).getByText(debt.notes)).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Batal' }))
    expect(screen.getByRole('button', { name: `Hapus hutang ${debt.notes}` })).toBeInTheDocument()
  })

  it('renders the requested Project stress fixture in the website without replacing normal data', () => {
    window.history.replaceState(null, '', '/?fixture=stress#projects')

    renderApp()

    expect(screen.getByRole('heading', { name: 'Project' })).toBeTruthy()
    expect(document.querySelector('.project-controls')?.textContent).toContain('238 Project')
    expect(document.querySelector('[data-company-summary="Holla"]')?.textContent).toContain('39')
    expect(document.querySelector('[data-company-summary="Hojja"]')?.textContent).toContain('69')
    expect(document.querySelector('[data-company-summary="Texturin Bali"]')?.textContent).toContain('47')
    expect(document.querySelector('[data-company-summary="Texturin Surabaya"]')?.textContent).toContain('83')
    expect(JSON.parse(localStorage.getItem(STRESS_FIXTURE_STORAGE_KEY) ?? 'null')?.projects).toHaveLength(238)
    expect(localStorage.getItem('hollawall-finance-demo-v3')).toBeNull()
  })

  it('renders the canonical shell with exactly nine owned navigation views', () => {
    renderApp()
    expect(screen.getByRole('heading', { name: 'Dashboard' })).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/demo/i)
    expect(screen.queryByRole('button', { name: /Reset data/i })).toBeNull()
    const menu = screen.getByRole('navigation', { name: 'Menu utama' })
    expect(within(menu).getAllByRole('button')).toHaveLength(9)
    expect([...menu.querySelectorAll<SVGElement>('.nav-glyph')].map((icon) => icon.dataset.navIcon)).toEqual([
      'gauge', 'cash-transfer', 'wallet', 'project-plan', 'attendance', 'operations', 'debt', 'report-book', 'agent',
    ])
    for (const [label, id] of [
      ['Dashboard', 'nav.dashboard'], ['Arus Kas', 'nav.cashflow'], ['Dompet', 'nav.wallets'],
      ['Project', 'nav.projects'], ['Presensi', 'nav.presensi'], ['Operasional Kantor', 'nav.office'], ['Hutang', 'nav.debts'], ['Laporan', 'nav.reports'], ['Agent', 'nav.agent'],
    ] as const) {
      const item = within(menu).getByRole('button', { name: new RegExp(`^${label}`) })
      expect(item.getAttribute('data-action-id')).toBe(id)
    }
    expect(within(menu).queryByRole('button', { name: /Perlu Ditinjau/ })).toBeNull()
  })

  it('keeps breadcrumbs and white page titles while removing yellow title labels', () => {
    renderApp()

    expect(document.querySelector('.breadcrumbs strong')?.textContent).toBe('Dashboard')
    expect(document.querySelector('.overview-command h1')?.textContent).toBe('Dashboard')
    expect(document.querySelector('.overview-command > div > .eyebrow')).toBeNull()

    nav('Arus Kas')
    expect(document.querySelector('.breadcrumbs strong')?.textContent).toBe('Arus Kas')
    expect(document.querySelector('.page-heading h1')?.textContent).toBe('Arus Kas')
    expect(document.querySelector('.page-heading > div > .eyebrow')).toBeNull()

    nav('Dompet')
    expect(document.querySelector('.breadcrumbs strong')?.textContent).toBe('Dompet')
    expect(document.querySelector('.page-heading h1')?.textContent).toBe('Dompet')
    expect(document.querySelector('.page-heading > div > .eyebrow')).toBeNull()
    expect(document.querySelector('.wallet-workspace > .ops-heading h2')?.textContent).toBe('Posisi kas per sumber')
    expect(document.querySelector('.wallet-workspace > .ops-heading .eyebrow')).toBeNull()

    nav('Project')
    expect(document.querySelector('.breadcrumbs strong')?.textContent).toBe('Project')
    expect(document.querySelector('.project-command-heading h1')?.textContent).toBe('Project')
    expect(document.querySelector('.project-command-heading .eyebrow')).toBeNull()

    nav('Operasional Kantor')
    expect(document.querySelector('.breadcrumbs strong')?.textContent).toBe('Operasional Kantor')
    expect(document.querySelector('.page-heading h1')?.textContent).toBe('Operasional Kantor')
    expect(document.querySelector('.page-heading > div > .eyebrow')).toBeNull()
    expect(screen.getAllByRole('heading', { name: 'Operasional Kantor' })).toHaveLength(1)
    expect(screen.queryByText('Kebutuhan kantor')).toBeNull()
    expect(screen.queryByText(/Biaya kantor terpisah dari Project/)).toBeNull()

    nav('Hutang')
    expect(document.querySelector('.breadcrumbs strong')?.textContent).toBe('Hutang')
    expect(document.querySelector('.page-heading h1')?.textContent).toBe('Hutang')
    expect(document.querySelector('.page-heading > div > .eyebrow')).toBeNull()
    expect(screen.getAllByRole('heading', { name: 'Hutang' })).toHaveLength(1)
    expect(screen.queryByText('Hutang antar-dompet')).toBeNull()
    expect(screen.queryByText(/Pergerakan internal ditampilkan terpisah/)).toBeNull()

    nav('Laporan')
    expect(document.querySelector('.breadcrumbs strong')?.textContent).toBe('Laporan')
    expect(document.querySelector('.report-workspace > .command-head h1')?.textContent).toBe('Laporan')
    expect(document.querySelector('.report-workspace > .command-head .eyebrow')).toBeNull()
  })

  it('keeps exports in Reports and preserves project context in the mobile breadcrumb', () => {
    renderApp()
    nav('Project')
    fireEvent.click(screen.getByRole('button', { name: 'Lihat timeline Holla' }))
    const candle = document.querySelector('button[data-project-candle]')!
    fireEvent.click(candle)
    fireEvent.click(screen.getByRole('button', { name: 'Buka Project' }))
    const projectName = document.querySelector('.project-detail-identity h1')?.textContent
    expect(projectName).toBeTruthy()
    expect(document.querySelector('.breadcrumbs strong')?.textContent).toBe(projectName)
    expect(screen.queryByRole('button', { name: 'Ekspor CSV' })).toBeNull()
    nav('Laporan')
    expect(screen.getByRole('button', { name: 'Ekspor CSV' }).getAttribute('data-action-id')).toBe('reports.export-csv')
    expect(screen.getByRole('button', { name: 'Ekspor PDF' }).getAttribute('data-action-id')).toBe('reports.export-pdf')
  })

  it('registers visible action controls with a stable id and one owner route', () => {
    renderApp()
    for (const label of ['Dashboard', 'Arus Kas', 'Dompet', 'Project', 'Presensi', 'Operasional Kantor', 'Hutang', 'Laporan']) nav(label)
    const registered = [...document.querySelectorAll<HTMLElement>('[data-action-id]')]
    expect(registered.length).toBeGreaterThan(7)
    expect(registered.every((control) => Boolean(control.dataset.ownerRoute))).toBe(true)
  })

  it('keeps the overview showcase dense, transparent, and additive', () => {
    renderApp()
    expect(screen.getByRole('heading', { name: 'Dashboard' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Arus kas per unit' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Pergerakan kas' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Sebaran saldo dompet' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Kontribusi Project terbesar' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Dompet' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Riwayat perubahan' })).toBeTruthy()
    expect(document.querySelectorAll('.overview-chart-grid .showcase-chart')).toHaveLength(2)
    expect(screen.getByRole('region', { name: 'Tren kas 12 bulan' })).toBeTruthy()
  })

  it('keeps cashflow as a full analytical workspace instead of one chart', () => {
    renderApp()
    nav('Arus Kas')
    expect(screen.getByRole('heading', { name: 'Arus Kas' })).toBeTruthy()
    expect(screen.getByText('Kas masuk eksternal')).toBeTruthy()
    expect(screen.getByText('Kas keluar eksternal')).toBeTruthy()
    expect(screen.getByText('Arus bersih eksternal')).toBeTruthy()
    expect(screen.getByText('Transfer internal terbuka')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Masuk vs keluar bulanan' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Tren arus kas tercatat' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Kontribusi bersih per perusahaan' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Ledger transaksi' })).toBeTruthy()
    expect(screen.getByLabelText('Tahun arus kas')).toBeTruthy()
    expect(document.querySelectorAll('.cashflow-workspace .showcase-chart')).toHaveLength(2)
  })

  it('drills from cashflow project rows into project-owned transaction detail', () => {
    renderApp()
    nav('Arus Kas')
    const project = document.querySelector<HTMLButtonElement>('.ops-ledger article > button')
    expect(project).toBeTruthy()
    fireEvent.click(project!)
    expect(window.location.hash).toMatch(/^#projects\?project=/)
    expect(screen.getByRole('button', { name: 'Kembali ke Project' })).toBeTruthy()
    expect(screen.queryByLabelText('Filter Project')).toBeNull()
  })

  it('keeps wallet analysis traceable from distribution to mutation ledger', () => {
    renderApp()
    nav('Dompet')
    expect(screen.getByRole('heading', { name: 'Posisi kas per sumber' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Sebaran saldo semua dompet' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Arus bulanan dompet terpilih' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Jejak sumber' })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Mutasi dompet' })).toBeTruthy()
    expect(screen.getByText('Masuk · seluruh data eksternal')).toBeTruthy()
    expect(screen.getByText('Keluar · seluruh data eksternal')).toBeTruthy()
    expect(screen.getByText('Arus bersih · seluruh data eksternal')).toBeTruthy()
    expect(screen.getByRole('navigation', { name: 'Pilih dompet' })).toBeTruthy()
    expect(screen.getAllByText('Holla · Hojja').length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText('Texturin Surabaya').length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText('Texturin Bali').length).toBeGreaterThanOrEqual(1)
    expect(document.querySelectorAll('.wallet-workspace .showcase-chart')).toHaveLength(2)
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Filter mutasi' })).getByRole('button', { name: 'Internal' }))
    expect(document.body.textContent).not.toMatch(/demo/i)

    nav('Operasional Kantor')
    expect(screen.getAllByRole('heading', { name: 'Operasional Kantor' })).toHaveLength(1)
    expect(screen.queryByText('Kebutuhan kantor')).toBeNull()
    expect(screen.queryByText(/Biaya kantor terpisah dari Project/)).toBeNull()
  })

  it('opens Project creation from the dashboard into the writable workspace without environment labels', () => {
    renderApp()
    fireEvent.click(screen.getByRole('button', { name: 'Tambah Project' }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getByRole('heading', { name: 'Buat Project baru' })).toBeTruthy()
    for (const label of ['Nama Project', 'Kontak klien', 'Dompet pencatatan', 'Unit usaha', 'Tanggal mulai', 'Alamat klien', 'Catatan kontrak']) {
      expect(dialog.getByLabelText(new RegExp(`^${label}`))).toBeTruthy()
    }
    expect(dialog.getByLabelText('Kerjasama dengan:')).toBeTruthy()
    expect(dialog.queryByLabelText('Perusahaan klien')).toBeNull()
    expect(dialog.getByRole('combobox', { name: /Nama klien/ })).toBeTruthy()
    expect(within(screen.getByRole('dialog')).queryByText(/demo/i)).toBeNull()
  })

  it('removes environment labels across every route and local transaction dialogs', () => {
    renderApp()
    for (const label of ['Dashboard', 'Arus Kas', 'Dompet', 'Project', 'Presensi', 'Operasional Kantor', 'Hutang', 'Laporan']) {
      nav(label)
      expect(document.body.textContent).not.toMatch(/demo/i)
      expect(screen.queryByRole('button', { name: /Reset data/i })).toBeNull()
    }
    nav('Operasional Kantor')
    fireEvent.click(screen.getAllByRole('button', { name: /Biaya kantor|Catat biaya/ })[0])
    expect(within(screen.getByRole('dialog')).queryByText(/demo/i)).toBeNull()
  })

  it('creates a project, persists it, and records an audit event', async () => {
    const first = renderApp()
    nav('Project')
    expect(screen.queryByRole('button', { name: 'Buat Project' })).toBeNull()
    expect(screen.getAllByRole('button', { name: 'Tambah Project' })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Tambah Project' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(/^Nama Project/), { target: { value: 'Integrasi Baru' } })
    fireEvent.change(within(dialog).getByRole('combobox', { name: /Nama klien/ }), { target: { value: 'Klien Integrasi' } })
    fireEvent.change(within(dialog).getByLabelText('Kerjasama dengan:'), { target: { value: 'Pak Adit' } })
    fireEvent.change(within(dialog).getByLabelText('Kontak klien'), { target: { value: '081234567890' } })
    fireEvent.change(within(dialog).getByLabelText('Alamat klien'), { target: { value: 'Jl. Integrasi 10, Surabaya' } })
    fireEvent.change(within(dialog).getByLabelText('Catatan kontrak'), { target: { value: 'Termin sesuai quotation.' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Simpan Project' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getAllByText('Integrasi Baru').length).toBeGreaterThan(0)
    expect(window.location.hash).toMatch(/^#projects\?project=prj-/)
    expect(screen.getAllByRole('button', { name: 'Tambah transaksi' })).toHaveLength(1)
    expect(JSON.parse(localStorage.getItem('hollawall-finance-demo-v3')!).projects.at(-1)).toMatchObject({
      status: 'active',
      client: 'Klien Integrasi',
      referral_name: 'Pak Adit',
      client_contact: '081234567890',
      client_address: 'Jl. Integrasi 10, Surabaya',
      notes: 'Termin sesuai quotation.',
    })

    first.unmount()
    renderApp()
    expect(screen.getAllByText('Integrasi Baru').length).toBeGreaterThan(0)
    expect(screen.getByText(/Kerjasama dengan: Pak Adit/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Ubah Project' }))
    expect(within(screen.getByRole('dialog')).getByLabelText('Kerjasama dengan:')).toHaveValue('Pak Adit')
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Batal' }))
    nav('Dashboard')
    expect(screen.getByText('Menambah Project Integrasi Baru')).toBeTruthy()
  })

  it('keeps the local demo fixture writable for transaction notification acceptance', async () => {
    window.history.replaceState(null, '', '/?fixture=demo#projects?project=p25-umbara&tab=transactions')
    render(<App />)

    expect(await screen.findByRole('heading', { name: 'Umbara Headquarters' })).toBeTruthy()
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Ringkasan', 'Transaksi', 'Pinjaman', 'Presensi', 'Quotation & Invoice', 'Audit'])
    fireEvent.click(screen.getByRole('button', { name: 'Tambah transaksi' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).queryByLabelText('Dompet Project')).toBeNull()
    expect(within(dialog).queryByLabelText('Unit usaha Project')).toBeNull()
    expect(within(dialog).getByLabelText('Kategori *')).toHaveValue('Bahan')
    fireEvent.change(within(dialog).getByLabelText('Dibeli oleh'), { target: { value: 'Naufal' } })
    fireEvent.change(within(dialog).getByLabelText('Jumlah *'), { target: { value: '500000' } })
    fireEvent.change(within(dialog).getByLabelText('Keterangan *'), { target: { value: 'Uji notifikasi transaksi' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tambah Transaksi' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(JSON.parse(localStorage.getItem('hollawall-finance-demo-v3')!).transactions.at(-1)).toMatchObject({ category: 'Bahan', purchased_by: 'Naufal', wallet: 'CV HB', company: 'Holla', project_id: 'p25-umbara' })
    expect(screen.getByText('Dibeli oleh Naufal')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Ubah transaksi Uji notifikasi transaksi' }))
    expect(within(screen.getByRole('dialog')).getByLabelText('Dibeli oleh')).toHaveValue('Naufal')
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Batal' }))
    expect(within(screen.getByRole('region', { name: 'Notifikasi' })).getByText('Transaksi ditambahkan.')).toBeTruthy()
    expect(window.location.search).toBe('?fixture=demo')
    expect(window.location.hash).toBe('#projects?project=p25-umbara&tab=transactions')
  })

  it.each(['active', 'completed'] as const)('opens Ringkasan instead of a separate Laba Rugi tab for a local %s project', async (status) => {
    const project = seedFinanceWorkspace().projects.find((item) => item.status === status && item.company === 'Holla')!
    window.history.replaceState(null, '', `/?fixture=demo#projects?project=${project.id}&tab=profitability`)
    render(<App />)
    const statement = await screen.findByRole('region', { name: 'Rincian kas berdasarkan kategori' })
    expect(screen.queryByRole('tab', { name: 'Laba Rugi' })).toBeNull()
    expect(screen.getByRole('tab', { name: 'Ringkasan' })).toHaveAttribute('aria-selected', 'true')
    expect(within(statement).getByText('Bagian investor (5% dari pemasukan)')).toBeTruthy()
    expect(within(statement).getByText('Laba bersih setelah investor')).toBeTruthy()
  })

  it('records a payment from documents and offers a preselected receipt without duplicating cash', async () => {
    const workspace = seedFinanceWorkspace()
    const paidBefore = workspace.transactions.filter((item) => item.project_id === 'p25-umbara' && item.direction === 'income').reduce((sum, item) => sum + item.amount, 0)
    localStorage.setItem('hollawall-finance-demo-v3', JSON.stringify(workspace))
    window.history.replaceState(null, '', '/?fixture=demo#projects?project=p25-umbara&tab=documents')
    renderApp()
    fireEvent.click(await screen.findByRole('button', { name: 'Catat pembayaran' }))
    const dialog = screen.getByRole('dialog', { name: 'Tambah transaksi' })
    expect(within(dialog).getByRole('radio', { name: 'Pemasukan' })).toBeChecked()
    expect(within(dialog).queryByRole('checkbox', { name: 'Pembayaran klien untuk Project' })).toBeNull()
    fireEvent.change(within(dialog).getByLabelText('Jumlah *'), { target: { value: '3000000' } })
    fireEvent.change(within(dialog).getByLabelText('Keterangan *'), { target: { value: 'Pembayaran cepat QA' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tambah Transaksi' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const next = screen.getByRole('region', { name: 'Pemasukan baru tercatat' })
    expect(next).toHaveTextContent('Rp 3.000.000')
    await waitFor(() => expect(screen.getByText('Sudah dibayar').parentElement).toHaveTextContent(new Intl.NumberFormat('id-ID').format(paidBefore + 3_000_000)))
    const storedPayment = JSON.parse(localStorage.getItem('hollawall-finance-demo-v3')!).transactions.find((item: { notes: string }) => item.notes === 'Pembayaran cepat QA')
    expect(storedPayment.contract_payment).toEqual({ invoice_id: null })
    const before = JSON.parse(localStorage.getItem('hollawall-finance-demo-v3')!).transactions.length
    fireEvent.click(within(next).getByRole('button', { name: 'Buat kuitansi' }))
    const checkbox = await screen.findByRole('checkbox', { name: /Pembayaran cepat QA/ })
    expect(checkbox).toBeChecked()
    expect(screen.getByLabelText('Nominal kuitansi Pembayaran cepat QA')).toHaveValue('Rp 3.000.000')
    expect(screen.getAllByRole('checkbox')).toHaveLength(1)
    expect(screen.queryByLabelText(/Disiapkan oleh/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Keterangan tambahan' }))
    expect(screen.getByLabelText(/Disiapkan oleh/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Pilih pembayaran lain/ }))
    expect(screen.getAllByRole('checkbox').length).toBeGreaterThan(1)
    fireEvent.click(screen.getByRole('button', { name: 'Simpan & terbitkan' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Unduh PDF' })).toBeTruthy())
    const records = JSON.parse(localStorage.getItem('hollawall-finance-local-project-documents-v1')!).documents
    expect(records.filter((item: { type: string; status: string }) => item.type === 'receipt' && item.status === 'issued')).toHaveLength(1)
    expect(JSON.parse(localStorage.getItem('hollawall-finance-demo-v3')!).transactions.length).toBe(before)
  })

  it('offers a direct payment action when there is no transaction for a receipt', async () => {
    const workspace = seedFinanceWorkspace()
    const project = workspace.projects.find((item) => item.status === 'active')!
    workspace.transactions = workspace.transactions.filter((item) => item.project_id !== project.id)
    localStorage.setItem('hollawall-finance-demo-v3', JSON.stringify(workspace))
    window.history.replaceState(null, '', `/?fixture=demo#projects?project=${project.id}&tab=documents`)
    renderApp()
    fireEvent.click(await screen.findByRole('button', { name: 'Buat kuitansi' }))
    expect(await screen.findByRole('heading', { name: 'Kuitansi belum bisa dibuat' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Catat pembayaran' }))
    const dialog = screen.getByRole('dialog', { name: 'Tambah transaksi' })
    expect(within(dialog).getByRole('radio', { name: 'Pemasukan' })).toBeChecked()
    expect(within(dialog).queryByRole('checkbox', { name: 'Pembayaran klien untuk Project' })).toBeNull()
  })

  it('opens the missing contract from Ringkasan and returns there when closed', async () => {
    window.history.replaceState(null, '', '/?fixture=demo#projects?project=p25-umbara&tab=overview')
    renderApp()
    fireEvent.click(await screen.findByRole('button', { name: 'Isi nilai kontrak' }))
    expect(await screen.findByRole('heading', { name: 'Ubah sales order' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Tutup penyusun dokumen' }))
    expect(await screen.findByRole('region', { name: /Ringkasan kas/ })).toBeInTheDocument()
  })

  it('counts existing project income towards the contract without connecting or duplicating it', async () => {
    const workspace = seedFinanceWorkspace()
    const income = workspace.transactions.find((item) => item.project_id && item.direction === 'income')!
    const project = workspace.projects.find((item) => item.id === income.project_id)!
    workspace.transactions = workspace.transactions.filter((item) => item.project_id !== project.id || item.direction !== 'income' || item.id === income.id)
    localStorage.setItem('hollawall-finance-demo-v3', JSON.stringify(workspace))
    const { documentApi, session } = createLocalProjectDocumentApis(() => workspace)
    const contract = createEmptyDocumentDraft(project.id, 'sales_order', project.started_on)
    contract.lines[0] = { ...contract.lines[0], description: 'Pekerjaan', unit_price: income.amount * 2 }
    const order = await documentApi.createDocument(contract).submit(session)
    await documentApi.issueDocument(order.id, order.lock_version).submit(session)
    window.history.replaceState(null, '', `/?fixture=demo#projects?project=${project.id}&tab=overview`)
    renderApp()
    await waitFor(() => expect(screen.getByText('Sisa nilai kontrak').parentElement).toHaveTextContent(new Intl.NumberFormat('id-ID').format(income.amount)))
    expect(screen.queryByText('Hubungkan pembayaran')).toBeNull()
    expect(JSON.parse(localStorage.getItem('hollawall-finance-demo-v3')!).transactions).toHaveLength(workspace.transactions.length)
  }, 30_000)

  it('persists an invoice payment immediately without requiring a receipt', async () => {
    const workspace = seedFinanceWorkspace()
    const project = workspace.projects.find((item) => item.status === 'active')!
    workspace.transactions = workspace.transactions.filter((item) => item.project_id !== project.id || item.direction !== 'income')
    localStorage.setItem('hollawall-finance-demo-v3', JSON.stringify(workspace))
    const { documentApi, session } = createLocalProjectDocumentApis(() => workspace)
    const contract = createEmptyDocumentDraft(project.id, 'sales_order', project.started_on)
    contract.lines[0] = { ...contract.lines[0], description: 'Pekerjaan', unit_price: 100_000_000 }
    const order = await documentApi.createDocument(contract).submit(session)
    await documentApi.issueDocument(order.id, order.lock_version).submit(session)
    const draft = createEmptyDocumentDraft(project.id, 'invoice', project.started_on)
    draft.lines[0] = { ...draft.lines[0], description: 'DP', unit_price: 40_000_000 }
    const invoice = await documentApi.createDocument(draft).submit(session)
    const issued = await documentApi.issueDocument(invoice.id, invoice.lock_version).submit(session)
    window.history.replaceState(null, '', `/?fixture=demo#projects?project=${project.id}&tab=documents`)
    const rendered = renderApp()
    fireEvent.click(await screen.findByRole('button', { name: `Catat pembayaran ${issued.number}` }))
    const dialog = screen.getByRole('dialog', { name: 'Tambah transaksi' })
    fireEvent.change(within(dialog).getByLabelText('Jumlah *'), { target: { value: '30000000' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tambah Transaksi' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(screen.getByText('Sudah dibayar').parentElement).toHaveTextContent('Rp 30.000.000'))
    expect(screen.getByText('Belum dibayar').parentElement).toHaveTextContent('Rp 70.000.000')
    const stored = JSON.parse(localStorage.getItem('hollawall-finance-demo-v3')!)
    expect(stored.transactions.at(-1).contract_payment).toEqual({ invoice_id: invoice.id, invoice_amount: 30_000_000 })
    rendered.unmount()
    renderApp()
    await waitFor(() => expect(screen.getByText('Sudah dibayar').parentElement).toHaveTextContent('Rp 30.000.000'))
    expect(screen.getByText(/Rp 10.000.000 tersisa/)).toBeInTheDocument()
  }, 30_000)

  it('allocates the remainder of one payment to another invoice without another cash entry', async () => {
    const workspace = seedFinanceWorkspace()
    const project = workspace.projects.find((item) => item.status === 'active')!
    workspace.transactions = workspace.transactions.filter((item) => item.project_id !== project.id || item.direction !== 'income')
    localStorage.setItem('hollawall-finance-demo-v3', JSON.stringify(workspace))
    const { documentApi, session } = createLocalProjectDocumentApis(() => workspace)
    const createInvoice = async (amount: number) => {
      const draft = createEmptyDocumentDraft(project.id, 'invoice', project.started_on)
      draft.lines[0] = { ...draft.lines[0], description: 'Termin', unit_price: amount }
      const saved = await documentApi.createDocument(draft).submit(session)
      return documentApi.issueDocument(saved.id, saved.lock_version).submit(session)
    }
    const first = await createInvoice(80_000_000)
    const second = await createInvoice(70_000_000)
    window.history.replaceState(null, '', `/?fixture=demo#projects?project=${project.id}&tab=documents`)
    renderApp()
    fireEvent.click(await screen.findByRole('button', { name: `Catat pembayaran ${first.number}` }))
    const dialog = screen.getByRole('dialog', { name: 'Tambah transaksi' })
    fireEvent.change(within(dialog).getByLabelText('Jumlah *'), { target: { value: '150000000' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tambah Transaksi' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const transactionsBefore = JSON.parse(localStorage.getItem('hollawall-finance-demo-v3')!).transactions
    const payment = transactionsBefore.at(-1)
    expect(payment.contract_payment).toMatchObject({ invoice_id: first.id, invoice_amount: 80_000_000 })
    fireEvent.click(within(screen.getByRole('region', { name: 'Pemasukan baru tercatat' })).getByRole('button', { name: 'Buat kuitansi' }))
    const receiptAmount = await screen.findByLabelText(`Nominal kuitansi Pembayaran ${first.number}`)
    expect(receiptAmount).toHaveValue('Rp 80.000.000')
    fireEvent.click(screen.getByRole('button', { name: 'Simpan & terbitkan' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Tutup dokumen' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Pakai pemasukan tercatat' }))
    fireEvent.change(screen.getByLabelText('Pilih pemasukan'), { target: { value: payment.id } })
    fireEvent.click(screen.getByRole('button', { name: 'Hubungkan' }))
    await waitFor(() => expect(JSON.parse(localStorage.getItem('hollawall-finance-demo-v3')!).transactions.at(-1).contract_payment.additional_allocations).toEqual([{ invoice_id: second.id, amount: 70_000_000 }]))
    expect(JSON.parse(localStorage.getItem('hollawall-finance-demo-v3')!).transactions).toHaveLength(transactionsBefore.length)
    await waitFor(() => expect(screen.getByText('Sudah dibayar').parentElement).toHaveTextContent('Rp 150.000.000'))
    fireEvent.click(await screen.findByRole('button', { name: `Buat kuitansi ${second.number}` }))
    const secondReceiptAmount = await screen.findByLabelText(`Nominal kuitansi Pembayaran ${first.number}`)
    expect(secondReceiptAmount).toHaveValue('Rp 70.000.000')
    expect(screen.getByRole('checkbox', { name: /Pembayaran INV/ })).toBeChecked()
    fireEvent.click(screen.getByRole('button', { name: 'Simpan & terbitkan' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Tutup dokumen' }))
    await waitFor(() => expect(screen.getByText('Sudah dibayar').parentElement).toHaveTextContent('Rp 150.000.000'))
    expect(screen.queryByText(/Data kontrak atau pembayaran perlu diperiksa/)).toBeNull()
  }, 30_000)

  it('keeps invalid project submission open without mutating storage', () => {
    renderApp()
    nav('Project')
    fireEvent.click(screen.getByRole('button', { name: 'Tambah Project' }))
    const before = localStorage.getItem('hollawall-finance-demo-v3')
    const dialog = screen.getByRole('dialog')
    fireEvent.submit(within(dialog).getByRole('button', { name: 'Simpan Project' }).closest('form')!)
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(localStorage.getItem('hollawall-finance-demo-v3')).toBe(before)
  })

  it('completes an active project and updates its status, candle marker, and audit trail', async () => {
    const workspace = seedFinanceWorkspace()
    const project = workspace.projects.find((item) => item.status === 'active' && item.started_on.startsWith('2026'))!
    workspace.projects = [project]
    workspace.transactions = workspace.transactions.filter((row) => row.project_id === project.id)
    localStorage.setItem('hollawall-finance-demo-v3', JSON.stringify(workspace))
    renderApp()
    nav('Project')
    openCompanyTimeline(project.company)

    fireEvent.click(screen.getByRole('button', { name: `Selesaikan ${project.name}` }))
    const dialog = screen.getByRole('dialog')
    const latestTransactionDate = workspace.transactions.reduce((latest, row) => row.date > latest ? row.date : latest, project.started_on)
    fireEvent.change(within(dialog).getByLabelText('Tanggal selesai *'), { target: { value: latestTransactionDate } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Selesaikan Project' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(within(screen.getByRole('region', { name: 'Notifikasi' })).getByText('Project diselesaikan.')).toBeTruthy()
    expect(document.querySelector('.status-chip.completed')?.textContent).toBe('Selesai')
    expect(document.querySelector('.project-market-completed')?.textContent).toContain('Selesai')
    expect(screen.queryByRole('button', { name: `Selesaikan ${project.name}` })).toBeNull()
    nav('Dashboard')
    expect(screen.getByText(`Memperbarui Project ${project.name}`)).toBeTruthy()
  }, 30_000)

  it('quick-completes an active project from the selection dock without opening a dialog', async () => {
    const workspace = seedFinanceWorkspace()
    const project = workspace.projects.find((item) => item.status === 'active' && item.started_on.startsWith('2026'))!
    workspace.projects = [project]
    workspace.transactions = workspace.transactions.filter((row) => row.project_id === project.id)
    localStorage.setItem('hollawall-finance-demo-v3', JSON.stringify(workspace))
    renderApp()
    nav('Project')
    openCompanyTimeline(project.company)

    fireEvent.click(document.querySelector(`[data-project-id="${project.id}"]`)!)
    fireEvent.click(screen.getByRole('button', { name: 'Selesaikan Project' }))

    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Notifikasi' })).getByText('Project diselesaikan.')).toBeTruthy())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.querySelector(`[data-project-id="${project.id}"]`)?.classList.contains('is-completed')).toBe(true)
    expect(JSON.parse(localStorage.getItem('hollawall-finance-demo-v3')!).projects[0].status).toBe('completed')
  }, 30_000)

  it('reactivates an accidentally completed project from project detail', async () => {
    const workspace = seedFinanceWorkspace()
    const project = workspace.projects.find((item) => item.status === 'completed' && item.started_on.startsWith('2026'))!
    workspace.projects = [project]
    workspace.transactions = workspace.transactions.filter((row) => row.project_id === project.id)
    localStorage.setItem('hollawall-finance-demo-v3', JSON.stringify(workspace))
    renderApp()
    nav('Project')
    openCompanyTimeline(project.company)
    const candle = document.querySelector(`[data-project-id="${project.id}"]`)!
    fireEvent.click(candle)
    fireEvent.click(screen.getByRole('button', { name: 'Buka Project' }))

    fireEvent.click(screen.getByRole('button', { name: 'Aktifkan Project' }))

    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Notifikasi' })).getByText('Project diaktifkan kembali.')).toBeTruthy())
    expect(screen.getByRole('region', { name: 'Status Project' }).textContent).toContain('Aktif')
    const stored = JSON.parse(localStorage.getItem('hollawall-finance-demo-v3')!).projects[0]
    expect(stored.status).toBe('active')
    expect(stored.completed_on).toBeNull()
  })

  it('navigates annual project data and exposes explicit completion ratios', () => {
    renderApp()
    nav('Project')
    const year = screen.getByRole('combobox', { name: 'Project per tahun' })
    for (const value of ['2024', '2025', '2026']) expect(within(year).getByRole('option', { name: value })).toBeTruthy()
    fireEvent.change(year, { target: { value: '2025' } })
    expect(screen.getByText('Selesai · 12/15')).toBeTruthy()
    expect(screen.getByLabelText('Status Project tahun 2025')).toBeTruthy()
  })

  it('keeps annual summaries aligned with company filters and exposes transaction ranges', () => {
    renderApp()
    nav('Project')
    fireEvent.change(screen.getByLabelText('Perusahaan'), { target: { value: 'Holla' } })
    const summary = screen.getByLabelText('Status Project tahun 2026')
    expect(within(summary).getByText(/Selesai · \d+\/5/)).toBeTruthy()
    expect(document.querySelectorAll('.project-market-canvas')).toHaveLength(0)
    expect(document.querySelectorAll('[data-company-summary]')).toHaveLength(4)
    expect(screen.getByText('10 / 18 aktif')).toBeTruthy()
    openCompanyTimeline('Holla')
    expect(screen.getByText('Rentang transaksi')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /transaksi pertama .* transaksi terakhir/ }).length).toBeGreaterThan(0)
  })

  it('opens project detail under Projects and restores view state with the explicit back action', async () => {
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(640)
    renderApp()
    nav('Project')
    fireEvent.change(screen.getByRole('combobox', { name: 'Project per tahun' }), { target: { value: '2025' } })
    fireEvent.change(screen.getByLabelText('Perusahaan'), { target: { value: 'Holla' } })
    fireEvent.click(screen.getByRole('button', { name: 'Lihat timeline Holla' }))
    const candle = document.querySelector('button[data-project-candle]')!
    fireEvent.click(candle)
    fireEvent.click(screen.getByRole('button', { name: 'Buka Project' }))
    expect(window.location.hash).toMatch(/^#projects\?project=/)
    fireEvent.click(screen.getByRole('button', { name: 'Kembali ke Project' }))
    await waitFor(() => expect(window.location.hash).toBe('#projects'))
    expect(screen.getByRole('heading', { name: 'Umur dan status Project' })).toBeTruthy()
    expect((screen.getByLabelText('Perusahaan') as HTMLSelectElement).value).toBe('Holla')
    expect(screen.getByRole('combobox', { name: 'Project per tahun' })).toHaveValue('2025')
    await waitFor(() => expect(window.scrollTo).toHaveBeenCalledWith({ top: 640, behavior: 'auto' }))
  })

  it('returns from a project drilldown to the Projects page with its view state', async () => {
    renderApp()
    nav('Project')
    expect(window.location.hash).toBe('#projects')
    fireEvent.change(screen.getByRole('combobox', { name: 'Project per tahun' }), { target: { value: '2025' } })
    fireEvent.change(screen.getByLabelText('Perusahaan'), { target: { value: 'Holla' } })
    fireEvent.click(screen.getByRole('button', { name: 'Lihat timeline Holla' }))
    const candle = document.querySelector('button[data-project-candle]')!
    fireEvent.click(candle)
    fireEvent.click(screen.getByRole('button', { name: 'Buka Project' }))
    expect(window.location.hash).toMatch(/^#projects\?project=/)
    expect(screen.getByRole('button', { name: 'Kembali ke Project' })).toBeTruthy()

    act(() => window.history.back())
    await waitFor(() => expect(window.location.hash).toBe('#projects'))
    expect(screen.getByRole('heading', { name: 'Umur dan status Project' })).toBeTruthy()
    expect((screen.getByLabelText('Perusahaan') as HTMLSelectElement).value).toBe('Holla')
    expect(screen.getByRole('combobox', { name: 'Project per tahun' })).toHaveValue('2025')
  })

  it('creates an office expense from an explicitly selected wallet', async () => {
    renderApp()
    nav('Operasional Kantor')
    fireEvent.click(screen.getAllByRole('button', { name: /Biaya kantor|Catat biaya/ })[0])
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Dompet *'), { target: { value: 'TX Bali' } })
    fireEvent.change(within(dialog).getByLabelText('Jumlah *'), { target: { value: '500000' } })
    fireEvent.change(within(dialog).getByLabelText('Keterangan *'), { target: { value: 'Listrik kantor QA' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tambah Transaksi' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByText('Listrik kantor QA')).toBeTruthy()
    expect(screen.getAllByText('TX Bali').length).toBeGreaterThan(0)
  })

  it('edits an office expense without introducing Project-only canonical fields', async () => {
    renderApp()
    nav('Operasional Kantor')
    fireEvent.click(screen.getAllByRole('button', { name: /^Ubah transaksi / })[0])
    const dialog = screen.getByRole('dialog')

    expect(within(dialog).getByLabelText('Dompet *')).toBeTruthy()
    expect(within(dialog).getByLabelText('Kategori *')).toBeTruthy()
    expect(within(dialog).queryByLabelText('Dompet Project')).toBeNull()
    expect(within(dialog).queryByText('Operasional Project', { selector: 'option' })).toBeNull()
  })

  it('filters report preview using the same seven visible scope labels and complete row set', () => {
    renderApp()
    nav('Laporan')
    expect(screen.getByRole('heading', { name: 'Laporan' })).toBeTruthy()
    const preview = screen.getByRole('region', { name: 'Pratinjau laporan' })
    expect(within(preview).getByLabelText('Filter aktif').children).toHaveLength(7)
    expect(within(preview).getAllByRole('row')).toHaveLength(95)
    expect(within(preview).queryByText(/Pratinjau menampilkan 50/)).toBeNull()
    fireEvent.change(screen.getByLabelText('Lingkup'), { target: { value: 'office' } })
    expect(within(preview).getAllByText('Operasional Kantor').length).toBeGreaterThan(0)
    expect(within(preview).getByText('4', { selector: '.preview-metrics strong' })).toBeTruthy()
  })

  it('keeps the mobile navigation state aligned with the 900px CSS breakpoint', async () => {
    const matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })
    vi.stubGlobal('matchMedia', matchMedia)
    renderApp()
    expect(matchMedia).toHaveBeenCalledWith('(max-width: 900px)')
    const aside = document.querySelector('aside.sidebar')!
    expect(aside.getAttribute('aria-hidden')).toBe('true')
    const hiddenButtons = within(aside as HTMLElement).getAllByRole('button', { hidden: true })
    expect(hiddenButtons.every((button) => button.tabIndex === -1)).toBe(true)
    const open = screen.getByRole('button', { name: 'Buka navigasi' })
    expect(open.getAttribute('aria-controls')).toBe('app-navigation')
    expect(open.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(open)
    expect(open.getAttribute('aria-expanded')).toBe('true')
    expect(document.querySelector('main')?.hasAttribute('inert')).toBe(true)
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Tutup navigasi'))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(open.getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelector('main')?.hasAttribute('inert')).toBe(false)
    await waitFor(() => expect(document.activeElement).toBe(open))
  })

  it('reconciles navigation focus and open state across breakpoint changes', async () => {
    let mobile = false
    let navigationListener: (() => void) | undefined
    const matchMedia = vi.fn((query: string) => ({
      get matches() { return query === '(max-width: 900px)' ? mobile : false },
      addEventListener: (_type: string, listener: () => void) => { if (query === '(max-width: 900px)') navigationListener = listener },
      removeEventListener: vi.fn(),
    }))
    vi.stubGlobal('matchMedia', matchMedia)
    renderApp()
    const activeNavigation = within(document.querySelector('aside.sidebar') as HTMLElement).getByRole('button', { name: 'Dashboard' })
    activeNavigation.focus()
    mobile = true
    act(() => navigationListener?.())
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Buka navigasi'))
    fireEvent.click(screen.getByRole('button', { name: 'Buka navigasi' }))
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Tutup navigasi'))
    mobile = false
    act(() => navigationListener?.())
    await waitFor(() => expect(document.activeElement?.textContent).toContain('Dashboard'))
    expect(document.querySelector('aside.sidebar')?.classList.contains('is-open')).toBe(false)
  })

  it('persists theme choice and exposes contextual add actions', async () => {
    renderApp()
    fireEvent.click(screen.getByRole('button', { name: 'Gunakan tema gelap' }))
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'))
    expect(localStorage.getItem('hollawall-theme')).toBe('dark')
    nav('Hutang')
    expect(screen.getAllByRole('button', { name: 'Tambah hutang' }).length).toBeGreaterThan(0)
    nav('Laporan')
    expect(screen.queryByRole('button', { name: /Tambah transaksi/ })).toBeNull()
  })
})
