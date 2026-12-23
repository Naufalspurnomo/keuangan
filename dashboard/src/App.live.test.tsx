import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import { LiveDashboardApp as App } from './App'
import { validLiveSnapshot } from './liveSnapshot.test'

const PROJECT_ALFA_ID = '00000000-0000-4000-8000-000000000101'
const PROJECT_BETA_ID = '00000000-0000-4000-8000-000000000102'
const CSRF_FIXTURE = 'synthetic-fixture-value'

const liveSnapshot = (): import('./snapshot').DashboardSnapshot => ({
  ...validLiveSnapshot(),
  meta: {
    ...validLiveSnapshot().meta,
    as_of: '2026-11-02T09:30:00Z',
    data_through: '2026-11-01',
  },
  wallets: [
    { source_key: 'wallet-live-1', name: 'Dompet Produksi Utama', balance: 12_500_000 },
    { source_key: 'wallet-live-2', name: 'Dompet Produksi Bali', balance: 2_500_000 },
    { source_key: 'wallet-live-3', name: 'Dompet Tak Terpetakan', balance: 750_000 },
  ],
  project_summaries: [
    { name: 'Project Produksi Alfa', project_id: PROJECT_ALFA_ID, portfolio: 'Hollawall' as const, net_cashflow: 9_000_000, transaction_count: 1, lifecycle_status: 'active' as const, started_on: '2026-10-01' },
    { name: 'Project Produksi Beta', project_id: PROJECT_BETA_ID, portfolio: 'Texturin' as const, net_cashflow: -1_500_000, transaction_count: 1, lifecycle_status: 'completed' as const, started_on: '2026-09-01', completed_on: '2026-10-31' },
  ],
  transactions: [
    {
      id: 981,
      source_key: 'tx-live-981',
      transaction_date: '2026-11-01',
      transaction_type: 'Pemasukan',
      amount: 9_000_000,
      wallet: 'Dompet Produksi Utama',
      company: 'Holla',
      project: 'Project Produksi Alfa',
      project_id: PROJECT_ALFA_ID,
      scope: 'project',
      notes: 'Pembayaran produksi aktual',
    },
    {
      id: 982,
      source_key: 'tx-live-982',
      transaction_date: '2026-10-31',
      transaction_type: 'Pengeluaran',
      amount: 1_500_000,
      wallet: 'Dompet Produksi Bali',
      company: 'Texturin Regional Baru',
      project: 'Project Produksi Beta',
      project_id: PROJECT_BETA_ID,
      scope: 'project',
      notes: 'Material produksi aktual',
    },
    {
      id: 983,
      source_key: 'tx-live-983',
      transaction_date: '2026-10-30',
      transaction_type: 'Pengeluaran',
      amount: 250_000,
      wallet: 'Dompet Tak Terpetakan',
      company: 'Unit Operasional Baru',
      project: 'Operasional',
      scope: 'office',
      office_category: 'Kategori Produksi Khusus',
      notes: 'Biaya kategori aktual',
    },
  ],
  debts: [{
    source_key: 'debt-live-1', date: '2026-10-20', amount: 500_000, notes: 'Pinjaman aktual',
    borrower: 'Dompet Tak Terpetakan', lender: 'Dompet Produksi Utama', status: 'OPEN',
  }],
  cash_trend: [
    { month: '2026-10', balance: 6_750_000, net_movement: -1_750_000 },
    { month: '2026-11', balance: 15_750_000, net_movement: 9_000_000 },
  ],
})

function liveResponse(snapshot = liveSnapshot()) {
  return new Response(JSON.stringify(snapshot), { status: 200, headers: { 'content-type': 'application/json' } })
}

function productionProjectsResponse(transactionLifecycle = false, wallet = 'CV HB(101)') {
  const company = wallet === 'TX SBY(216)' ? 'TEXTURIN-Surabaya'
    : wallet === 'TX BALI(087)' ? 'TEXTURIN-Bali'
      : 'HOLLA'
  return new Response(JSON.stringify({
    api_version: 'dashboard.v1',
    data: {
      items: [{
        id: '123e4567-e89b-42d3-a456-426614174000',
        name: 'Kontrak Panggung Utama',
        client_name: 'PT Klien Produksi',
        client_company: 'PT Klien Produksi',
        client_address: 'Surabaya',
        client_contact: 'Operasional',
        issuer_key: 'cv-holla-berkreasi',
        status: 'active',
        start_date: '2026-11-01',
        completion_date: null,
        contract_notes: '',
        wallet,
        company,
        lock_version: 1,
        archived_at: null,
        created_at: '2026-11-01T00:00:00Z',
        updated_at: '2026-11-01T00:00:00Z',
      }],
    },
    meta: { capabilities: { project_document_writes_enabled: false, transaction_correction_reversal: transactionLifecycle } },
  }), { status: 200, headers: { 'content-type': 'application/json' } })
}

function writableProductionProjectsResponse() {
  const response = productionProjectsResponse()
  return response.json().then((body) => new Response(JSON.stringify({
    ...body,
    meta: { capabilities: { project_document_writes_enabled: true, transaction_correction_reversal: false, hard_delete: true } },
  }), { status: 200, headers: { 'content-type': 'application/json' } }))
}

function writeSessionResponse(canonicalFinanceWrites = true, writesEnabled = true, debtWritesEnabled = false) {
  return new Response(JSON.stringify({
    api_version: 'dashboard.v1',
    data: {
      csrf_token: CSRF_FIXTURE,
      capabilities: {
        writes_enabled: writesEnabled,
        canonical_finance_writes_enabled: canonicalFinanceWrites,
        canonical_debt_writes_enabled: debtWritesEnabled,
      },
    },
  }), { status: 200, headers: { 'content-type': 'application/json' } })
}

function canonicalMutationResponse(action: 'correction' | 'reversal') {
  return new Response(JSON.stringify({
    api_version: 'finance.v1',
    data: {
      transaction: {
        id: action === 'correction'
          ? '00000000-0000-4000-8000-000000000212'
          : '00000000-0000-4000-8000-000000000213',
        version: 2,
        status: action,
        amount: 300_000,
      },
      duplicate: false,
    },
  }), { status: 201, headers: { 'content-type': 'application/json' } })
}

function recordedTransactionResponse() {
  return new Response(JSON.stringify({
    api_version: 'dashboard.v1',
    data: {
      recorded: true,
      authority: 'postgresql',
      transaction_id: '00000000-0000-4000-8000-000000000601',
      transaction_version: 1,
      duplicate: false,
    },
  }), { status: 201, headers: { 'content-type': 'application/json' } })
}

const forbiddenProductionCopy = /DATA LIVE|Workspace live|Mode live|PostgreSQL|buku besar produksi|pemetaan kanonis|snapshot live|kontrak snapshot|ID Project PostgreSQL/i

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((accept, decline) => { resolve = accept; reject = decline })
  return { promise, resolve, reject }
}

function expectNoProductionChatter() {
  expect(document.body.textContent).not.toMatch(forbiddenProductionCopy)
}

function navigation() {
  return within(document.querySelector('aside.sidebar') as HTMLElement)
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  window.history.replaceState(null, '', '/admin/')
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  localStorage.clear()
  sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('production live source mode', () => {
  it('keeps the normal development entry read-only even when the server offers writes', async () => {
    const request = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).startsWith('/admin/api/projects.php?action=list')) return writableProductionProjectsResponse()
      return liveResponse()
    })
    vi.stubGlobal('fetch', request)
    render(<App forceReadOnly />)
    await screen.findByRole('heading', { name: 'Dashboard' })
    expect(screen.queryByRole('button', { name: 'Tambah Project' })).toBeNull()
    expect(request.mock.calls.some(([input]) => String(input).includes('write-session.php'))).toBe(false)
    fireEvent.click(navigation().getByRole('button', { name: 'Project' }))
    await screen.findByRole('heading', { name: 'Project' })
    expect(screen.queryByRole('button', { name: 'Buat Project' })).toBeNull()
  })

  it('defers project focus refresh until the Project route becomes active', async () => {
    let projectReads = 0
    const request = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).startsWith('/admin/api/projects.php?action=list')) {
        projectReads += 1
        return productionProjectsResponse()
      }
      return liveResponse()
    })
    vi.stubGlobal('fetch', request)
    render(<App />)
    await screen.findByRole('heading', { name: 'Dashboard' })
    await waitFor(() => expect(projectReads).toBe(1))

    act(() => window.dispatchEvent(new Event('focus')))
    await act(async () => { await Promise.resolve() })
    expect(projectReads).toBe(1)

    fireEvent.click(navigation().getByRole('button', { name: 'Project' }))
    await screen.findByRole('heading', { name: 'Project' })
    await waitFor(() => expect(projectReads).toBe(2))
  })

  it('keeps a cancelled debt correction quiet without sending a mutation', async () => {
    const snapshot = liveSnapshot()
    snapshot.debts[0] = { ...snapshot.debts[0], debt_id: '00000000-0000-4000-8000-000000000201', version: 1, events: [{ id: '00000000-0000-4000-8000-000000000202', event_type: 'disbursement', amount: 500_000, occurred_at: '2026-10-20T00:00:00Z' }] }
    const request = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/admin/api/write-session.php') return writeSessionResponse(true, true, true)
      if (String(input).startsWith('/admin/api/projects.php?action=list')) return productionProjectsResponse()
      return liveResponse(snapshot)
    })
    vi.stubGlobal('fetch', request)
    render(<App />)
    await screen.findByRole('heading', { name: 'Dashboard' })
    fireEvent.click(navigation().getByRole('button', { name: 'Hutang' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Ubah hutang Pinjaman aktual' }))
    const dialog = screen.getByRole('dialog', { name: 'Ubah hutang' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Batal' }))
    expect(screen.queryByText('Ubah hutang dibatalkan.')).toBeNull()
    expect(request.mock.calls.some(([input]) => String(input).includes('action=correct'))).toBe(false)
  })

  it('retries an uncertain debt correction with the same idempotency key', async () => {
    const snapshot = liveSnapshot()
    snapshot.debts[0] = { ...snapshot.debts[0], debt_id: '00000000-0000-4000-8000-000000000201', version: 1, events: [{ id: '00000000-0000-4000-8000-000000000202', event_type: 'disbursement', amount: 500_000, occurred_at: '2026-10-20T00:00:00Z' }] }
    let attempts = 0
    const request = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input)
      if (url === '/admin/api/write-session.php') return writeSessionResponse(true, true, true)
      if (url.startsWith('/admin/api/projects.php?action=list')) return productionProjectsResponse()
      if (url.includes('action=correct')) {
        attempts += 1
        if (attempts === 1) throw new TypeError('connection lost')
        return new Response(JSON.stringify({ api_version: 'finance.v1', data: { debt: { id: '00000000-0000-4000-8000-000000000201', version: 2, status: 'open' }, duplicate: true } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return liveResponse(snapshot)
    })
    vi.stubGlobal('fetch', request)
    render(<App />)
    await screen.findByRole('heading', { name: 'Dashboard' })
    fireEvent.click(navigation().getByRole('button', { name: 'Hutang' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Ubah hutang Pinjaman aktual' }))
    const dialog = screen.getByRole('dialog', { name: 'Ubah hutang' })
    fireEvent.change(within(dialog).getByLabelText(/Alasan perubahan/), { target: { value: 'Perbaikan nominal' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Simpan' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Belum pasti')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Simpan' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Ubah hutang' })).toBeNull())
    const writes = request.mock.calls.filter(([input]) => String(input).includes('action=correct'))
    expect(writes).toHaveLength(2)
    expect(writes[0][1]?.body).toEqual(writes[1][1]?.body)
    expect(writes[0][1]?.headers).toEqual(writes[1][1]?.headers)
  })

  it('reports a committed debt correction even if the snapshot refresh fails', async () => {
    const snapshot = liveSnapshot()
    snapshot.debts[0] = { ...snapshot.debts[0], debt_id: '00000000-0000-4000-8000-000000000201', version: 1, events: [{ id: '00000000-0000-4000-8000-000000000202', event_type: 'disbursement', amount: 500_000, occurred_at: '2026-10-20T00:00:00Z' }] }
    let snapshots = 0
    const request = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input)
      if (url === '/admin/api/snapshot.php') return ++snapshots === 1 ? liveResponse(snapshot) : new Response('{}', { status: 503, headers: { 'content-type': 'application/json' } })
      if (url === '/admin/api/write-session.php') return writeSessionResponse(true, true, true)
      if (url.startsWith('/admin/api/projects.php?action=list')) return productionProjectsResponse()
      if (url.includes('action=correct')) return new Response(JSON.stringify({ api_version: 'finance.v1', data: { debt: { id: '00000000-0000-4000-8000-000000000201', version: 2, status: 'open' }, duplicate: false } }), { status: 200, headers: { 'content-type': 'application/json' } })
      return liveResponse(snapshot)
    })
    vi.stubGlobal('fetch', request)
    render(<App />)
    await screen.findByRole('heading', { name: 'Dashboard' })
    fireEvent.click(navigation().getByRole('button', { name: 'Hutang' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Ubah hutang Pinjaman aktual' }))
    const dialog = screen.getByRole('dialog', { name: 'Ubah hutang' })
    fireEvent.change(within(dialog).getByLabelText(/Alasan perubahan/), { target: { value: 'Perbaikan nominal' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Simpan' }))
    expect(await screen.findByText(/Perubahan hutang tersimpan, tapi tampilannya belum diperbarui/)).toBeVisible()
    expect(screen.queryByRole('dialog', { name: 'Ubah hutang' })).toBeNull()
    expect(request.mock.calls.filter(([input]) => String(input).includes('action=correct'))).toHaveLength(1)
  })

  it('prefetches the project registry with snapshot and reuses it for the transaction route', async () => {
    const snapshotResponse = deferred<Response>()
    const projectsResponse = deferred<Response>()
    const starts: string[] = []
    window.history.replaceState(null, '', `/admin/#projects?project=123e4567-e89b-42d3-a456-426614174000&tab=transactions`)
    const request = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      starts.push(url)
      if (url === '/admin/api/snapshot.php') return snapshotResponse.promise
      if (url.startsWith('/admin/api/projects.php?action=list')) return projectsResponse.promise
      if (url === '/admin/api/write-session.php') return Promise.resolve(writeSessionResponse(false, false))
      return Promise.resolve(liveResponse())
    })
    vi.stubGlobal('fetch', request)

    render(<App />)
    await waitFor(() => {
      expect(starts).toContain('/admin/api/snapshot.php')
      expect(starts).toContain('/admin/api/projects.php?action=list')
    })

    projectsResponse.resolve(productionProjectsResponse())
    await act(async () => { await projectsResponse.promise; await Promise.resolve() })
    expect(screen.getByRole('status')).toHaveTextContent('Memuat data keuangan')

    snapshotResponse.resolve(liveResponse())
    await screen.findByRole('tabpanel')
    expect(screen.getByRole('tabpanel')).toHaveClass('project-transaction-detail')
    expect(starts.filter((url) => url.startsWith('/admin/api/projects.php?action=list'))).toHaveLength(1)
  })

  it('opens the single canonical production project form from the live project add control', async () => {
    const request = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/admin/api/write-session.php') return writeSessionResponse(false, false)
      if (url.startsWith('/admin/api/projects.php?action=list')) return writableProductionProjectsResponse()
      return liveResponse()
    })
    vi.stubGlobal('fetch', request)
    render(<App />)
    await screen.findByRole('heading', { name: 'Dashboard' })

    fireEvent.click(await screen.findByRole('button', { name: 'Tambah Project' }))

    expect(screen.getByRole('dialog', { name: 'Buat Project' })).toBeInTheDocument()
    expect(screen.getByLabelText('Dompet', { selector: 'select' })).toHaveValue('CV HB(101)')
  })

  it('does not expose transaction creation for a legacy-only write session', async () => {
    const request = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/admin/api/write-session.php') return writeSessionResponse(false, true)
      if (url.startsWith('/admin/api/projects.php?action=list')) return productionProjectsResponse()
      return liveResponse()
    })
    vi.stubGlobal('fetch', request)
    render(<App />)
    await screen.findByRole('heading', { name: 'Dashboard' })

    fireEvent.click(navigation().getByRole('button', { name: 'Project' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Buka Project Kontrak Panggung Utama' }))

    expect(screen.queryByRole('button', { name: 'Tambah transaksi' })).toBeNull()
  })

  it.each(['CV HB(101)', 'TX SBY(216)', 'TX BALI(087)'])('preserves canonical project wallet %s in the Hutang shortcut', async (wallet) => {
    const request = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/admin/api/write-session.php') return writeSessionResponse(true, false, true)
      if (url.startsWith('/admin/api/projects.php?action=list')) return productionProjectsResponse(false, wallet)
      return liveResponse()
    })
    vi.stubGlobal('fetch', request)
    render(<App />)
    await screen.findByRole('heading', { name: 'Dashboard' })

    fireEvent.click(navigation().getByRole('button', { name: 'Project' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Buka Project Kontrak Panggung Utama' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Pinjaman' }))
    fireEvent.click(screen.getByRole('button', { name: 'Buka Hutang' }))

    expect(screen.getByLabelText('Dompet peminjam')).toHaveValue(wallet)
  })

  it('opens the review queue from the dashboard', async () => {
    const request = vi.fn(async (input: RequestInfo | URL) => String(input).includes('write-session')
      ? writeSessionResponse(false)
      : String(input).includes('/projects') ? productionProjectsResponse() : liveResponse())
    vi.stubGlobal('fetch', request)
    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: 'Perlu ditinjau' }))

    expect(window.location.hash).toBe('#inbox-reviews')
    expect(await screen.findByRole('heading', { name: 'Perlu Ditinjau' })).toBeInTheDocument()
  })
  it('renders PostgreSQL projects and routes the live detail workspace by UUID', async () => {
    const request = vi.fn(async (input: RequestInfo | URL) => String(input).startsWith('/admin/api/projects.php?action=list')
      ? productionProjectsResponse()
      : liveResponse())
    vi.stubGlobal('fetch', request)

    render(<App />)
    await screen.findByRole('heading', { name: 'Dashboard' })
    fireEvent.click(navigation().getByRole('button', { name: 'Project' }))

    fireEvent.click(await screen.findByRole('button', { name: 'Buka Project Kontrak Panggung Utama' }))
    expect(screen.queryByText('123e4567-e89b-42d3-a456-426614174000')).toBeNull()
    expect(screen.getByRole('tab', { name: 'Transaksi' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel')).toHaveClass('project-transaction-detail')
    expect(screen.getByRole('tab', { name: 'Quotation & Invoice' })).toBeTruthy()
    expect(window.location.hash).toContain('project=123e4567-e89b-42d3-a456-426614174000')
    expect(request).toHaveBeenCalledWith('/admin/api/projects.php?action=list', expect.objectContaining({ credentials: 'same-origin' }))
  }, 30_000)

  it('posts the first transaction for a PostgreSQL project using its UUID', async () => {
    let postedBody: Record<string, unknown> | undefined
    const request = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/admin/api/write-session.php') return writeSessionResponse()
      if (url === '/admin/api/transactions.php') {
        postedBody = JSON.parse(String(init?.body)) as Record<string, unknown>
        return recordedTransactionResponse()
      }
      if (url.startsWith('/admin/api/projects.php?action=list')) return productionProjectsResponse()
      return liveResponse()
    })
    vi.stubGlobal('fetch', request)
    render(<App />)
    await screen.findByRole('heading', { name: 'Dashboard' })

    fireEvent.click(navigation().getByRole('button', { name: 'Project' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Buka Project Kontrak Panggung Utama' }))
    fireEvent.click(screen.getByRole('button', { name: 'Tambah transaksi' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).queryByLabelText('Project *')).toBeNull()
    expect(within(dialog).queryByLabelText('Dompet Project')).toBeNull()
    expect(within(dialog).queryByLabelText('Unit usaha Project')).toBeNull()
    fireEvent.change(within(dialog).getByLabelText('Jumlah *'), { target: { value: '500000' } })
    fireEvent.change(within(dialog).getByLabelText('Keterangan *'), { target: { value: 'Biaya Project pertama' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tambah Transaksi' }))
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })

    expect(postedBody).toMatchObject({
      project: '123e4567-e89b-42d3-a456-426614174000',
      wallet: 'CV HB(101)',
      company: 'HOLLA',
    })
  }, 30_000)

  it('creates an active production project and opens its transaction workspace', async () => {
    const createdId = '223e4567-e89b-42d3-a456-426614174001'
    const created = {
      id: createdId,
      name: 'Project Online Baru',
      client_name: 'Klien Online',
      client_company: '', client_address: '', client_contact: '',
      issuer_key: 'hollawall', wallet: 'TX SBY(216)', company: 'TEXTURIN-Surabaya',
      status: 'active', start_date: '2026-11-11', completion_date: null, contract_notes: '',
      lock_version: 1, archived_at: null, created_at: '2026-11-11T00:00:00Z', updated_at: '2026-11-11T00:00:00Z',
    }
    let createBody: Record<string, unknown> | undefined
    const request = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/admin/api/write-session.php') return writeSessionResponse()
      if (url.startsWith('/admin/api/projects.php?action=list')) return writableProductionProjectsResponse()
      if (url === `/admin/api/projects.php?action=get&project_id=${createdId}`) {
        return new Response(JSON.stringify({ api_version: 'dashboard.v1', data: created, meta: { capabilities: { project_document_writes_enabled: true } } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url === '/admin/api/projects.php' && init?.method === 'POST') {
        createBody = JSON.parse(String(init.body)) as Record<string, unknown>
        return new Response(JSON.stringify({ api_version: 'dashboard.v1', data: { project: created }, meta: { capabilities: { project_document_writes_enabled: true } } }), { status: 201, headers: { 'content-type': 'application/json' } })
      }
      return liveResponse()
    })
    vi.stubGlobal('fetch', request)
    render(<App />)
    await screen.findByRole('heading', { name: 'Dashboard' })

    fireEvent.click(navigation().getByRole('button', { name: 'Project' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Buat Project' }))
    fireEvent.change(screen.getByLabelText('Nama Project'), { target: { value: created.name } })
    fireEvent.change(screen.getByRole('combobox', { name: /Nama klien/ }), { target: { value: created.client_name } })
    fireEvent.change(screen.getByLabelText('Dompet', { selector: 'select' }), { target: { value: 'TX SBY(216)' } })
    expect(screen.getByLabelText('Unit usaha')).toHaveValue('TEXTURIN-Surabaya')
    expect(screen.queryByRole('option', { name: 'TX SBY' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Simpan Project' }))

    await screen.findByRole('heading', { name: created.name })
    expect(window.location.hash).toBe(`#projects?project=${createdId}&tab=transactions`)
    expect(screen.getByRole('tab', { name: 'Transaksi' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('button', { name: 'Tambah transaksi' })).toBeTruthy()
    expect(screen.getByRole('status')).toHaveTextContent('Project dibuat. Sekarang bisa mulai catat transaksi.')
    expect(createBody).toMatchObject({ action: 'create', values: { name: created.name, wallet: 'TX SBY(216)', company: 'TEXTURIN-Surabaya', status: 'active' } })
  }, 30_000)

  it('retries only project readback after create succeeds with a lost response path', async () => {
    const createdId = '223e4567-e89b-42d3-a456-426614174002'
    const created = {
      id: createdId, name: 'Project Readback Aman', client_name: 'Klien Aman',
      client_company: '', client_address: '', client_contact: '', issuer_key: 'hollawall',
      wallet: 'CV HB(101)', company: 'HOLLA', status: 'active', start_date: '2026-11-11',
      completion_date: null, contract_notes: '', lock_version: 1, archived_at: null,
      created_at: '2026-11-11T00:00:00Z', updated_at: '2026-11-11T00:00:00Z',
    }
    let posts = 0
    let reads = 0
    const request = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/admin/api/write-session.php') return writeSessionResponse()
      if (url.startsWith('/admin/api/projects.php?action=list')) return writableProductionProjectsResponse()
      if (url === `/admin/api/projects.php?action=get&project_id=${createdId}`) {
        reads += 1
        if (reads === 1) return new Response(JSON.stringify({ error: { code: 'upstream_unavailable', message: 'Readback Project terputus.' } }), { status: 503, headers: { 'content-type': 'application/json' } })
        return new Response(JSON.stringify({ api_version: 'dashboard.v1', data: created, meta: { capabilities: { project_document_writes_enabled: true } } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url === '/admin/api/projects.php' && init?.method === 'POST') {
        posts += 1
        return new Response(JSON.stringify({ api_version: 'dashboard.v1', data: { project: created }, meta: { capabilities: { project_document_writes_enabled: true } } }), { status: 201, headers: { 'content-type': 'application/json' } })
      }
      return liveResponse()
    })
    vi.stubGlobal('fetch', request)
    render(<App />)
    await screen.findByRole('heading', { name: 'Dashboard' })
    fireEvent.click(navigation().getByRole('button', { name: 'Project' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Buat Project' }))
    fireEvent.change(screen.getByLabelText('Nama Project'), { target: { value: created.name } })
    fireEvent.change(screen.getByRole('combobox', { name: /Nama klien/ }), { target: { value: created.client_name } })
    fireEvent.click(screen.getByRole('button', { name: 'Simpan Project' }))

    await screen.findByText('Readback Project terputus.')
    expect(posts).toBe(1)
    fireEvent.click(screen.getByRole('button', { name: 'Simpan Project' }))
    await screen.findByRole('heading', { name: created.name })
    expect(posts).toBe(1)
    expect(reads).toBe(2)
  }, 30_000)

  it('keeps a newer project mutation when an older background refresh resolves later', async () => {
    const staleRefresh = deferred<Response>()
    const original = await productionProjectsResponse().json() as { data: { items: Array<Record<string, unknown>> } }
    const current = original.data.items[0]
    const completed = { ...current, status: 'completed', completion_date: '2026-11-16', lock_version: 2 }
    let listReads = 0
    const request = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/admin/api/write-session.php') return writeSessionResponse()
      if (url.startsWith('/admin/api/projects.php?action=list')) {
        listReads += 1
        return listReads === 1 ? writableProductionProjectsResponse() : staleRefresh.promise
      }
      if (url.startsWith(`/admin/api/projects.php?action=get&project_id=${current.id}`)) {
        return new Response(JSON.stringify({ api_version: 'dashboard.v1', data: completed, meta: { capabilities: { project_document_writes_enabled: true, hard_delete: true } } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url === '/admin/api/projects.php' && init?.method === 'POST') {
        return new Response(JSON.stringify({ api_version: 'dashboard.v1', data: completed, meta: { capabilities: { project_document_writes_enabled: true, hard_delete: true } } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return liveResponse()
    })
    vi.stubGlobal('fetch', request)
    render(<App />)
    await screen.findByRole('heading', { name: 'Dashboard' })
    fireEvent.click(navigation().getByRole('button', { name: 'Project' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Buka Project Kontrak Panggung Utama' }))

    act(() => window.dispatchEvent(new Event('focus')))
    await waitFor(() => expect(listReads).toBe(2))
    fireEvent.click(screen.getByRole('button', { name: 'Selesaikan Project' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Aktifkan Project' })).toBeTruthy())

    staleRefresh.resolve(await writableProductionProjectsResponse())
    await act(async () => { await staleRefresh.promise; await Promise.resolve() })
    expect(screen.getByRole('button', { name: 'Aktifkan Project' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Selesaikan Project' })).toBeNull()
  })

  it('fails project write capabilities closed when a registry refresh fails', async () => {
    let listReads = 0
    const request = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/admin/api/write-session.php') return writeSessionResponse()
      if (url.startsWith('/admin/api/projects.php?action=list')) {
        listReads += 1
        if (listReads === 1) return writableProductionProjectsResponse()
        throw new Error('session expired')
      }
      return liveResponse()
    })
    vi.stubGlobal('fetch', request)
    render(<App />)
    await screen.findByRole('heading', { name: 'Dashboard' })
    fireEvent.click(navigation().getByRole('button', { name: 'Project' }))
    expect(await screen.findByRole('button', { name: 'Buat Project' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Muat ulang Project' }))
    const warning = await screen.findByText(/Daftar belum diperbarui/)
    expect(warning).toHaveTextContent('masih data sebelumnya')
    expect(screen.queryByRole('button', { name: 'Buat Project' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Hapus permanen/ })).toBeNull()
  })

  it('gates and persists canonical correction and reversal before authoritative refresh', async () => {
    const snapshot = liveSnapshot()
    const canonicalId = '00000000-0000-4000-8000-000000000210'
    snapshot.transactions[2] = {
      ...snapshot.transactions[2],
      canonical_transaction_id: canonicalId,
      transaction_version: 1,
    }
    const mutations: Array<{ url: string; body: Record<string, unknown>; headers: Headers }> = []
    let snapshotReads = 0
    const request = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/admin/api/write-session.php') return writeSessionResponse(true)
      if (url.startsWith('/admin/api/transactions.php?action=')) {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>
        mutations.push({ url, body, headers: new Headers(init?.headers) })
        return canonicalMutationResponse(url.includes('action=correction') ? 'correction' : 'reversal')
      }
      if (url.startsWith('/admin/api/projects.php?action=list')) return productionProjectsResponse(true)
      snapshotReads += 1
      return liveResponse(snapshot)
    })
    vi.stubGlobal('fetch', request)
    render(<App />)
    await screen.findByRole('heading', { name: 'Dashboard' })
    fireEvent.click(navigation().getByRole('button', { name: 'Operasional Kantor' }))

    fireEvent.click(await screen.findByRole('button', { name: 'Ubah transaksi Biaya kategori aktual' }))
    const correctionDialog = await screen.findByRole('dialog')
    fireEvent.change(within(correctionDialog).getByLabelText('Jumlah *'), { target: { value: '300000' } })
    fireEvent.change(within(correctionDialog).getByLabelText('Alasan perubahan *'), { target: { value: 'Nominal vendor terkoreksi' } })
    fireEvent.click(within(correctionDialog).getByRole('button', { name: 'Simpan' }))
    await screen.findByText('Transaksi diperbarui.')
    fireEvent.click(screen.getByRole('button', { name: 'Hapus transaksi Biaya kategori aktual' }))
    const reversalDialog = await screen.findByRole('dialog')
    fireEvent.change(within(reversalDialog).getByLabelText('Alasan dihapus *'), { target: { value: 'Transaksi dibatalkan vendor' } })
    fireEvent.click(within(reversalDialog).getByRole('button', { name: 'Hapus transaksi' }))
    await screen.findByText('Transaksi dihapus.')

    expect(mutations).toHaveLength(2)
    expect(mutations[0].url).toBe(`/admin/api/transactions.php?action=correction&transaction_id=${canonicalId}`)
    expect(mutations[0].body).toMatchObject({ expected_version: 1, amount: 300_000, reason: 'Nominal vendor terkoreksi' })
    expect(mutations[1].url).toBe(`/admin/api/transactions.php?action=reversal&transaction_id=${canonicalId}`)
    expect(mutations[1].body).toMatchObject({ expected_version: 1, reason: 'Transaksi dibatalkan vendor' })
    expect(mutations[0].headers.get('X-CSRF-Token')).toBe(CSRF_FIXTURE)
    const correctionKey = mutations[0].headers.get('Idempotency-Key')
    const reversalKey = mutations[1].headers.get('Idempotency-Key')
    expect(correctionKey).toMatch(/^\S{16,128}$/)
    expect(reversalKey).toMatch(/^\S{16,128}$/)
    expect(correctionKey).toBe(mutations[0].body.idempotency_key)
    expect(reversalKey).toBe(mutations[1].body.idempotency_key)
    expect(correctionKey).not.toBe(reversalKey)
    expect(snapshotReads).toBeGreaterThanOrEqual(3)
  })

  it('keeps the complete dashboard shell, analytics, routes, reports, and source-grounded unknown values', async () => {
    const request = vi.fn(async (_input?: RequestInfo | URL) => liveResponse())
    vi.stubGlobal('fetch', request)

    render(<App />)

    expect(await screen.findByRole('heading', { name: 'Dashboard' })).toBeTruthy()
    expect(document.querySelector('.app-shell.finance-workspace-shell')).toBeTruthy()
    expect(navigation().getByRole('button', { name: 'Dashboard' })).toBeTruthy()
    expect(navigation().getByRole('button', { name: 'Arus Kas' })).toBeTruthy()
    expect(navigation().getByRole('button', { name: 'Dompet' })).toBeTruthy()
    expect(navigation().getByRole('button', { name: 'Project' })).toBeTruthy()
    expect(navigation().getByRole('button', { name: 'Operasional Kantor' })).toBeTruthy()
    expect(navigation().getByRole('button', { name: 'Hutang' })).toBeTruthy()
    expect(navigation().getByRole('button', { name: 'Laporan' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Uang masuk dan keluar' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Saldo per dompet' })).toBeTruthy()
    expect(screen.getByText('Dompet Tak Terpetakan')).toBeTruthy()

    expect(screen.queryByText('Workspace demo')).toBeNull()
    expect(screen.queryByText('Workspace live')).toBeNull()

    fireEvent.click(navigation().getByRole('button', { name: 'Operasional Kantor' }))
    expect(window.location.hash).toBe('#office')
    expect(screen.getByText('Kategori Produksi Khusus')).toBeTruthy()
    expect(screen.getByText('Biaya kategori aktual')).toBeTruthy()
    expect(screen.queryByText('DATA LIVE')).toBeNull()
    expect(screen.queryByText('DATA DEMO')).toBeNull()

    fireEvent.click(navigation().getByRole('button', { name: 'Laporan' }))
    expect(window.location.hash).toBe('#reports')
    expect(screen.getByRole('heading', { name: 'Laporan' })).toBeTruthy()
    expect(screen.getByText('Texturin Regional Baru')).toBeTruthy()
    expect(screen.queryByText('Unit Operasional Baru')).toBeNull()
    expect(screen.queryByText(/DATA LIVE/i)).toBeNull()
    expect(screen.queryByText(/DATA DEMO/i)).toBeNull()
    expect(screen.queryByText(/^DEMO$/i)).toBeNull()
    expect(request).toHaveBeenCalledWith('/admin/api/snapshot.php', expect.objectContaining({ credentials: 'same-origin' }))
  })

  it('keeps Agent mounted and avoids a second state fetch after route return', async () => {
    let agentStateReads = 0
    const agentState = {
      providers: [], ready: false, conversations: [], memories: [], active_run: null, writes_enabled: false,
    }
    const request = vi.fn(async (input?: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/admin/api/write-session.php') return writeSessionResponse(false, false)
      if (url.startsWith('/admin/api/projects.php?action=list')) return productionProjectsResponse()
      if (url === '/admin/api/agent.php?action=state') {
        agentStateReads += 1
        return new Response(JSON.stringify({ data: agentState }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return liveResponse()
    })
    vi.stubGlobal('fetch', request)
    render(<App />)
    await screen.findByRole('heading', { name: 'Dashboard' })

    fireEvent.click(navigation().getByRole('button', { name: 'Agent' }))
    await screen.findByRole('heading', { name: 'Hubungkan model AI dulu' })
    expect(agentStateReads).toBe(1)

    fireEvent.click(navigation().getByRole('button', { name: 'Presensi' }))
    fireEvent.click(navigation().getByRole('button', { name: 'Agent' }))
    expect(screen.getByRole('heading', { name: 'Hubungkan model AI dulu' })).toBeTruthy()
    expect(agentStateReads).toBe(1)
  })

  it('is read-only, never seeds the demo workspace, and keeps theme behavior', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => liveResponse()))

    render(<App />)

    await screen.findByRole('heading', { name: 'Dashboard' })
    expect(screen.queryByText(/Data keuangan demo tersimpan/)).toBeNull()
    expect(screen.queryByRole('button', { name: /Reset/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /Tambah transaksi/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /Tambah Project/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /Tambah hutang/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /Ubah transaksi/i })).toBeNull()
    expect(screen.queryByText('Audit data demo')).toBeNull()
    expect(localStorage.getItem('hollawall-finance-demo-v3')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Gunakan tema gelap' }))
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'))
    expect(localStorage.getItem('hollawall-theme')).toBe('dark')
    expect(localStorage.getItem('hollawall-finance-demo-v3')).toBeNull()
  })

  it('keeps snapshot failure closed instead of mounting or seeding demo data', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'unavailable' }), {
      status: 503,
      headers: { 'content-type': 'application/json' },
    })))

    render(<App />)

    expect(await screen.findByRole('alert')).toHaveTextContent('Data belum bisa dibuka')
    expect(document.querySelector('.app-shell')).toBeNull()
    expect(localStorage.getItem('hollawall-finance-demo-v3')).toBeNull()
  })

  it('quarantines projects without canonical UUID and never queries presensi with generated identity', async () => {
    const snapshot = liveSnapshot()
    snapshot.project_summaries[0] = { ...snapshot.project_summaries[0], project_id: undefined }
    const request = vi.fn(async (_input?: RequestInfo | URL) => liveResponse(snapshot))
    vi.stubGlobal('fetch', request)

    render(<App />)
    await screen.findByRole('heading', { name: 'Dashboard' })
    fireEvent.click(navigation().getByRole('button', { name: 'Project' }))

    expect(screen.queryByRole('button', { name: 'Buka Project Project Produksi Alfa' })).toBeNull()
    expect(request.mock.calls.some(([input]) => String(input).includes('/admin/api/presensi.php'))).toBe(false)
  })

  it('queries presensi only with an explicit canonical project mapping', async () => {
    const snapshot = liveSnapshot()
    snapshot.project_summaries[0] = { ...snapshot.project_summaries[0], project_id: PROJECT_ALFA_ID }
    const request = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('/admin/api/presensi.php')) {
        return new Response(JSON.stringify({ version: 'presensi.admin.v1', records: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url.startsWith('/admin/api/projects.php?action=list')) return productionProjectsResponse()
      if (url === '/admin/api/write-session.php') return writeSessionResponse()
      return liveResponse(snapshot)
    })
    vi.stubGlobal('fetch', request)

    render(<App />)
    await screen.findByRole('heading', { name: 'Dashboard' })
    fireEvent.click(navigation().getByRole('button', { name: 'Project' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Buka Project Kontrak Panggung Utama' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Presensi' }))

    await screen.findByText('Belum ada presensi untuk Kontrak Panggung Utama')
    expect(request).toHaveBeenCalledWith(
      '/admin/api/presensi.php?project_id=123e4567-e89b-42d3-a456-426614174000',
      expect.objectContaining({ credentials: 'same-origin' }),
    )
    expect(request.mock.calls.some(([input]) => String(input).includes('project_id=Project-produksi-alfa'))).toBe(false)
  })

  it('removes implementation chatter from every production route and transaction form', async () => {
    const request = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('/admin/api/projects.php?action=list')) return productionProjectsResponse()
      if (url === '/admin/api/write-session.php') return writeSessionResponse()
      return liveResponse()
    })
    vi.stubGlobal('fetch', request)
    render(<App />)

    await screen.findByRole('heading', { name: 'Dashboard' })
    expectNoProductionChatter()
    for (const page of ['Arus Kas', 'Dompet', 'Operasional Kantor', 'Hutang', 'Laporan']) {
      fireEvent.click(navigation().getByRole('button', { name: page }))
      expectNoProductionChatter()
    }
    fireEvent.click(navigation().getByRole('button', { name: 'Project' }))
    await screen.findByRole('heading', { name: 'Project' })
    expectNoProductionChatter()
    fireEvent.click(screen.getByRole('button', { name: 'Buka Project Kontrak Panggung Utama' }))
    expectNoProductionChatter()
    fireEvent.click(screen.getByRole('tab', { name: 'Ringkasan' }))
    expect(await screen.findByRole('heading', { name: 'Ada angka yang belum cocok' })).toBeTruthy()
    expect(screen.queryByRole('tab', { name: 'Laba Rugi' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Lihat transaksi' }))
    expect(screen.getByRole('heading', { name: 'Daftar transaksi' })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Pinjaman' }))
    expect(await screen.findByRole('heading', { name: 'Pinjaman untuk Project' })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Riwayat' }))
    expect(await screen.findByRole('heading', { name: 'Riwayat perubahan Project' })).toBeTruthy()

    fireEvent.click(navigation().getByRole('button', { name: 'Dashboard' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Lihat Project' }))
    expect(await screen.findByRole('heading', { name: 'Project' })).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expectNoProductionChatter()
  })

  it('shows the project cash statement and investor deduction for a reconciled live snapshot', async () => {
    const projectId = '123e4567-e89b-42d3-a456-426614174000'
    const snapshot = liveSnapshot()
    snapshot.meta = { ...snapshot.meta, source: 'Hollawall PostgreSQL canonical ledger', freshness: 'fresh', data_completeness: { valid_rows: 2, invalid_rows: 0, completeness_pct: 100 } }
    snapshot.project_summaries = [{ name: 'Kontrak Panggung Utama', project_id: projectId, wallet: 'CV HB(101)', company: 'HOLLA', net_cashflow: 690_000, transaction_count: 2, cash_postings_reconciled: true }]
    snapshot.transactions = [
      { id: 1, source_key: 'live-income', canonical_transaction_id: '00000000-0000-4000-8000-000000000201', transaction_version: 1, transaction_date: '2026-11-01', transaction_type: 'Pemasukan', amount: 1_000_000, admin_fee: 10_000, wallet: 'CV HB(101)', company: 'HOLLA', project: 'Kontrak Panggung Utama', project_id: projectId, scope: 'project', category: 'DP' },
      { id: 2, source_key: 'live-expense', canonical_transaction_id: '00000000-0000-4000-8000-000000000202', transaction_version: 1, transaction_date: '2026-11-02', transaction_type: 'Pengeluaran', amount: 300_000, wallet: 'CV HB(101)', company: 'HOLLA', project: 'Kontrak Panggung Utama', project_id: projectId, scope: 'project', category: 'Gaji' },
    ]
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('/admin/api/projects.php?action=list')) return productionProjectsResponse()
      if (url === '/admin/api/write-session.php') return writeSessionResponse()
      if (url.includes('action=ideal_targets')) return new Response(JSON.stringify({ api_version: 'dashboard.v1', data: { project_id: projectId, targets: { A: {}, B: {}, C: {} }, lock_version: 0 }, meta: { capabilities: {} } }), { status: 200, headers: { 'content-type': 'application/json' } })
      if (url.includes('action=payment_summary')) return new Response(JSON.stringify({ api_version: 'dashboard.v1', data: { project_id: projectId, contract_total: 2_000_000, contract_outstanding: 1_000_000, paid_total: 1_000_000, invoiced_total: 0, unbilled_total: 2_000_000, overpaid_total: 0, unapplied_total: 1_000_000, payment_status: 'PARTIALLY_PAID', invoices: [] }, meta: { capabilities: {} } }), { status: 200, headers: { 'content-type': 'application/json' } })
      return liveResponse(snapshot)
    }))
    window.history.replaceState(null, '', `/admin/#projects?project=${projectId}&tab=overview`)
    render(<App />)
    const statement = await screen.findByRole('region', { name: 'Rincian kas per kategori' })
    expect(within(statement).getByRole('row', { name: /Total pengeluaran/ })).toHaveTextContent('Rp 310.000')
    expect(within(statement).getByRole('row', { name: /Bagian investor/ })).toHaveTextContent('Rp 50.000')
    expect(within(statement).getByRole('row', { name: /Laba bersih/ })).toHaveTextContent('Rp 640.000')
    await waitFor(() => expect(screen.getByText('Sisa nilai kontrak')).toBeVisible())
    expect(await screen.findByText(/Angka awal hanya contoh/)).toBeVisible()
    expect(screen.queryByRole('tab', { name: 'Laba Rugi' })).toBeNull()
  })

  it('reconciles a committed project delete after response loss without sending a second delete', async () => {
    let deleteCommitted = false
    let deleteRequests = 0
    vi.stubGlobal('confirm', vi.fn(() => true))
    vi.stubGlobal('prompt', vi.fn(() => 'hapus'))
    const request = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/admin/api/write-session.php') return writeSessionResponse(false, false)
      if (url.startsWith('/admin/api/projects.php?action=list')) {
        if (!deleteCommitted) return writableProductionProjectsResponse()
        const response = await writableProductionProjectsResponse()
        const body = await response.json()
        return new Response(JSON.stringify({ ...body, data: { items: [] } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url === '/admin/api/projects.php' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { action?: string }
        if (body.action === 'delete') {
          deleteRequests += 1
          deleteCommitted = true
          throw new TypeError('simulated response loss')
        }
      }
      return liveResponse()
    })
    vi.stubGlobal('fetch', request)
    render(<App />)
    await screen.findByRole('heading', { name: 'Dashboard' })

    fireEvent.click(navigation().getByRole('button', { name: 'Project' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Buka Project Kontrak Panggung Utama' }))
    fireEvent.click(screen.getByRole('button', { name: 'Hapus Project selamanya' }))
    fireEvent.click(within(screen.getByRole('alertdialog', { name: 'Hapus Project selamanya?' })).getByRole('button', { name: 'Batal' }))
    expect(deleteRequests).toBe(0)
    fireEvent.click(screen.getByRole('button', { name: 'Hapus Project selamanya' }))
    const dialog = screen.getByRole('alertdialog', { name: 'Hapus Project selamanya?' })
    const submit = within(dialog).getByRole('button', { name: 'Hapus permanen' })
    expect(submit).toBeDisabled()
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Hapus' } })
    expect(submit).toBeDisabled()
    expect(deleteRequests).toBe(0)
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'hapus' } })
    fireEvent.click(submit)

    await screen.findByText('Project dan semua isinya dihapus.')
    expect(deleteRequests).toBe(1)
    expect(screen.queryByRole('button', { name: 'Buka Project Kontrak Panggung Utama' })).toBeNull()
  })

  it('does not report hard-delete success when reconciliation still finds an archived target', async () => {
    let deleteRequests = 0
    vi.stubGlobal('confirm', vi.fn(() => true))
    vi.stubGlobal('prompt', vi.fn(() => 'hapus'))
    const request = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/admin/api/write-session.php') return writeSessionResponse(false, false)
      if (url.startsWith('/admin/api/projects.php?action=list')) {
        const response = await writableProductionProjectsResponse()
        if (deleteRequests === 0) return response
        const body = await response.json()
        body.data.items[0].archived_at = '2026-11-16T00:00:00Z'
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url === '/admin/api/projects.php' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { action?: string }
        if (body.action === 'delete') {
          deleteRequests += 1
          throw new TypeError('simulated response loss')
        }
      }
      return liveResponse()
    })
    vi.stubGlobal('fetch', request)
    render(<App />)
    await screen.findByRole('heading', { name: 'Dashboard' })

    fireEvent.click(navigation().getByRole('button', { name: 'Project' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Buka Project Kontrak Panggung Utama' }))
    fireEvent.click(screen.getByRole('button', { name: 'Hapus Project selamanya' }))
    const dialog = screen.getByRole('alertdialog', { name: 'Hapus Project selamanya?' })
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'hapus' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Hapus permanen' }))

    await waitFor(() => expect(deleteRequests).toBe(1))
    expect(screen.queryByText('Project dan semua isinya dihapus.')).toBeNull()
  })

  it('closes after the committed write while refresh runs, warns on refresh failure, then polls again', async () => {
    vi.useFakeTimers()
    let snapshotRequests = 0
    const preCommitPoll = deferred<Response>()
    const postCommitReadback = deferred<Response>()
    const request = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/admin/api/snapshot.php') {
        snapshotRequests += 1
        if (snapshotRequests === 2) return preCommitPoll.promise
        if (snapshotRequests === 3) return postCommitReadback.promise
        return liveResponse()
      }
      if (url === '/admin/api/write-session.php') return writeSessionResponse()
      if (url === '/admin/api/transactions.php') return recordedTransactionResponse()
      if (url.startsWith('/admin/api/projects.php?action=list')) return productionProjectsResponse()
      return liveResponse()
    })
    vi.stubGlobal('fetch', request)
    render(<App />)
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    expect(snapshotRequests).toBe(2)

    fireEvent.click(screen.getByRole('button', { name: 'Operasional kantor' }))
    fireEvent.click(screen.getAllByRole('button', { name: /Biaya kantor|Catat biaya/ })[0])
    fireEvent.change(screen.getByLabelText('Jumlah *'), { target: { value: '500000' } })
    fireEvent.change(screen.getByLabelText('Keterangan *'), { target: { value: 'Biaya kantor hari ini' } })
    fireEvent.click(screen.getByRole('button', { name: 'Tambah Transaksi' }))
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(snapshotRequests).toBe(2)
    expect(within(screen.getByRole('region', { name: 'Notifikasi' })).getByText('Transaksi tersimpan.')).toBeTruthy()

    await act(async () => { preCommitPoll.resolve(liveResponse()); await Promise.resolve(); await Promise.resolve() })
    expect(snapshotRequests).toBe(3)

    await act(async () => { postCommitReadback.reject(new Error('snapshot offline')); await Promise.resolve(); await Promise.resolve() })
    expect(within(screen.getByRole('region', { name: 'Notifikasi' })).getByText(/Transaksi sudah tersimpan, tapi angkanya belum diperbarui/)).toBeTruthy()

    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    expect(snapshotRequests).toBe(4)
  })
})
