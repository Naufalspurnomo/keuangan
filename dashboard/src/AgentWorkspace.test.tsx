import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import AgentMarkdown from './AgentMarkdown'
import AgentWorkspace from './AgentWorkspace'
import { AgentApiError, createAgentApi, type AgentApi, type AgentFileContent, type AgentPlan, type AgentProvider, type AgentRun, type AgentState } from './agentApi'
import { cellLabel, createAgentCsv, createAgentXlsx, readable } from './agentFiles'
import type { FinanceWorkspace } from './financeWorkspace'
import { strFromU8, unzipSync } from 'fflate'

const provider: AgentProvider = {
  id: 'p1', name: 'OpenAI Compatible (Prod)', prefix: 'oc-prod', api_type: 'chat_completions', base_url: 'https://ai.example/v1', has_key: true,
  key_hint: '…7890', model: 'model-a', models: ['model-a', 'model-b'], supports_tools: true, checked_at: null, active: true, encrypted_transport: true,
}
const ready: AgentState = { providers: [provider], ready: true, conversations: [], memories: [], active_run: null, writes_enabled: true }
const run = (values: Partial<AgentRun> = {}): AgentRun => ({
  id: 'r1', conversation_id: 'c1', prompt: 'halo', status: 'done', steps: [], plans: [], files: [], answer: 'Hai.', error: null, unverified: [], live: null,
  model: 'model-a', created_at: '2026-12-23T02:00:00Z', updated_at: '2026-12-23T02:00:00Z', ...values,
})
const plan = (values: Partial<AgentPlan> = {}): AgentPlan => ({
  judul: 'Catat pembelian cat', status: 'menunggu', butuh_hapus: false,
  aksi: [{ jenis: 'catat_transaksi', label: 'Catat pengeluaran', fields: [['Jumlah', 'Rp500.000'], ['Tanggal', '2026-12-23']], warnings: [], status: 'menunggu' }], ...values,
})
const saved = (value: AgentPlan): AgentPlan => ({ ...value, status: 'selesai', aksi: value.aksi.map((item) => ({ ...item, status: 'berhasil' })) })
const workspace = { projects: [{ id: 'x', name: 'Mural Jayapura', status: 'active', started_on: '2026-12-01' }] } as unknown as FinanceWorkspace

function fakeApi(values: Partial<Record<keyof AgentApi, unknown>> = {}) {
  const none = vi.fn(async () => { throw new AgentApiError('tidak dipakai', 'unused') })
  return {
    state: vi.fn(async () => ready), conversation: vi.fn(async () => ({ runs: [] })), run: none, file: none, start: none, stop: none, confirm: none, cancel: none,
    retry: none, deleteConversation: none, deleteMemory: none, checkProvider: none, saveProvider: none, activateProvider: none, deleteProvider: none, ...values,
  } as unknown as AgentApi & Record<keyof AgentApi, ReturnType<typeof vi.fn>>
}
const show = (api: AgentApi, onDataChanged?: () => void) => render(<AgentWorkspace workspace={workspace} csrfToken="csrf" live api={api} onDataChanged={onDataChanged} />)
async function say(text: string) {
  const input = await screen.findByLabelText('Pesan untuk Agent')
  fireEvent.change(input, { target: { value: text } })
  fireEvent.keyDown(input, { key: 'Enter' })
  return input as HTMLTextAreaElement
}

beforeEach(() => {
  sessionStorage.clear()
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('Agent conversation', () => {
  it('sends free text, follows the steps, and shows the answer', async () => {
    const api = fakeApi({
      start: vi.fn(async (prompt: string) => run({ prompt, status: 'queued', answer: null })),
      run: vi.fn().mockResolvedValueOnce(run({ status: 'running', answer: null, steps: [{ label: 'Membuka project', detail: 'Mural Jayapura', ok: true }] }))
        .mockResolvedValue(run({ answer: 'Uang masuk **Rp10.000.000**.' })),
    })
    show(api)
    await say('projek jayapura gimana kabarnya')
    expect(api.start).toHaveBeenCalledWith('projek jayapura gimana kabarnya', null, expect.stringMatching(/^agent-/))
    expect(await screen.findByText('Membuka project')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Hentikan' })).toBeTruthy()
    expect((await screen.findByText('Rp10.000.000', {}, { timeout: 3000 })).tagName).toBe('STRONG')
    expect(screen.getByRole('button', { name: 'Kirim' })).toBeTruthy()
  })

  it('keeps the text and reuses the same key when sending fails', async () => {
    const start = vi.fn().mockRejectedValueOnce(new AgentApiError('Koneksi terputus.', 'network_error')).mockResolvedValue(run())
    show(fakeApi({ start }))
    const input = await say('halo')
    expect(await screen.findByText('Koneksi terputus.')).toBeTruthy()
    await waitFor(() => expect(input.value).toBe('halo'))
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(await screen.findByText('Hai.')).toBeTruthy()
    expect(start.mock.calls[0][2]).toBe(start.mock.calls[1][2])
  })

  it('saves only after Konfirmasi and then refreshes the dashboard once', async () => {
    const changed = vi.fn()
    const confirm = vi.fn(async () => run({ status: 'executing', answer: null, plans: [plan({ status: 'disimpan' })] }))
    const api = fakeApi({
      start: vi.fn(async () => run({ status: 'awaiting', answer: null, plans: [plan()] })), confirm,
      run: vi.fn(async () => run({ plans: [saved(plan())], answer: 'Sudah dicatat.' })),
    })
    show(api, changed)
    await say('beli cat 500rb')
    const card = await screen.findByRole('region', { name: 'Catat pembelian cat' })
    expect(within(card).getByText('Rp500.000')).toBeTruthy()
    expect(within(card).getByText('23 Des 2026')).toBeTruthy()
    expect(confirm).not.toHaveBeenCalled()
    fireEvent.click(within(card).getByRole('button', { name: 'Konfirmasi' }))
    expect(await screen.findByText('Sudah dicatat.', {}, { timeout: 3000 })).toBeTruthy()
    expect(screen.getByText('Tersimpan')).toBeTruthy()
    expect(confirm).toHaveBeenCalledWith('r1', undefined)
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('needs the word hapus before a delete can be confirmed', async () => {
    const confirm = vi.fn(async () => run({ plans: [saved(plan({ butuh_hapus: true }))] }))
    show(fakeApi({ start: vi.fn(async () => run({ status: 'awaiting', answer: null, plans: [plan({ butuh_hapus: true })] })), confirm }))
    await say('hapus yang tadi')
    const button = await screen.findByRole('button', { name: 'Konfirmasi' })
    expect(button).toHaveProperty('disabled', true)
    fireEvent.change(screen.getByLabelText(/Ketik/), { target: { value: 'hapus' } })
    fireEvent.click(button)
    await waitFor(() => expect(confirm).toHaveBeenCalledWith('r1', 'hapus'))
  })

  it('closes a waiting card when the admin asks for something else', async () => {
    const start = vi.fn().mockResolvedValueOnce(run({ status: 'awaiting', answer: null, plans: [plan()] })).mockResolvedValue(run({ id: 'r2', status: 'awaiting', answer: null, plans: [plan({ judul: 'Catat ulang' })] }))
    show(fakeApi({ start }))
    await say('beli cat 500rb')
    await screen.findByRole('button', { name: 'Konfirmasi' })
    await say('eh salah, 550')
    expect(await screen.findByText(/Diganti oleh permintaan berikutnya/)).toBeTruthy()
    expect(start.mock.calls[1][1]).toBe('c1')
    expect(screen.getAllByRole('button', { name: 'Konfirmasi' })).toHaveLength(1)
  })

  it('reopens a run that is still working after the page is opened again', async () => {
    const working = run({ status: 'running', answer: null, prompt: 'laporan dong' })
    const api = fakeApi({ state: vi.fn(async () => ({ ...ready, active_run: { id: 'r1', conversation_id: 'c1' } })), conversation: vi.fn(async () => ({ runs: [working] })), run: vi.fn(async () => working), stop: vi.fn(async () => run({ status: 'stopped', answer: null })) })
    show(api)
    expect(await screen.findByText('laporan dong')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Hentikan' }))
    expect(await screen.findByText('Dihentikan.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Lanjutkan' })).toBeTruthy()
  })

  it('flags amounts that are not in the data and offers a retry after a failure', async () => {
    const retry = vi.fn(async () => run({ answer: 'Beres.' }))
    show(fakeApi({ start: vi.fn(async () => run({ status: 'failed', error: 'Model tidak menjawab.', answer: 'Total Rp9.', unverified: ['Rp9'] })), retry }))
    await say('total?')
    expect(await screen.findByText(/tidak ditemukan di data dashboard/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Coba lagi' }))
    expect(await screen.findByText('Beres.')).toBeTruthy()
  })

  it('does not call the server from the local demo', () => {
    const request = vi.fn()
    vi.stubGlobal('fetch', request)
    render(<AgentWorkspace workspace={workspace} csrfToken="" live={false} />)
    expect(screen.getByText(/dashboard yang sudah login/)).toBeTruthy()
    expect(request).not.toHaveBeenCalled()
  })
})

describe('Agent provider settings', () => {
  it('checks and saves an OpenAI-compatible provider without keeping the key on screen', async () => {
    let state: AgentState = { ...ready, providers: [], ready: false }
    const checkProvider = vi.fn().mockRejectedValueOnce(new AgentApiError('API key ditolak provider.', 'unauthorized')).mockResolvedValue({ models: ['model-a'], supports_tools: true })
    const saveProvider = vi.fn(async () => { state = ready; return provider })
    show(fakeApi({ state: vi.fn(async () => state), checkProvider, saveProvider }))
    fireEvent.click(await screen.findByRole('button', { name: 'Hubungkan model' }))
    const fill = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
    fill(/^Name/, 'OpenAI Compatible (Prod)'); fill(/^Prefix/, 'OC Prod'); fill(/^Base URL/, 'http://1.2.3.4:20128/v1'); fill(/^API Key/, 'sk-rahasia'); fill(/^Model ID/, 'model-a')
    expect(screen.getByLabelText(/^Prefix/)).toHaveProperty('value', 'oc-prod')
    expect(screen.getByLabelText(/^API Key/)).toHaveProperty('type', 'password')
    expect(screen.getByText(/HTTP, tanpa enkripsi/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Check' }))
    expect(await screen.findByText('API key ditolak provider.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Check' }))
    expect(await screen.findByText('Terhubung.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Simpan' }))
    expect(await screen.findByText('Sedang dipakai')).toBeTruthy()
    expect(saveProvider).toHaveBeenCalledWith(expect.objectContaining({ prefix: 'oc-prod', api_key: 'sk-rahasia', api_type: 'chat_completions' }))
    expect(document.body.innerHTML).not.toContain('sk-rahasia')
  })

  it('switches model and explains when it cannot use tools', async () => {
    const activateProvider = vi.fn(async () => { throw new AgentApiError('Model ini tidak bisa memakai alat.', 'tools_unsupported') })
    show(fakeApi({ activateProvider }))
    fireEvent.click(await screen.findByRole('button', { name: 'Pengaturan' }))
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'model-b' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Pakai model ini' })) })
    expect(activateProvider).toHaveBeenCalledWith('p1', 'model-b')
    expect(screen.getByText('Model ini tidak bisa memakai alat.')).toBeTruthy()
  })
})

describe('Agent API client', () => {
  it('sends writes with the session token and one key, and passes server messages on', async () => {
    const request = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ api_version: 'dashboard.v1', data: run() }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'agent_busy', message: 'Tunggu sebentar.' } }), { status: 409 }))
    const api = createAgentApi(() => 'csrf-1', request)
    await api.start('halo', null, 'agent-key-1')
    const [url, options] = request.mock.calls[0]
    expect(url).toBe('/admin/api/agent.php?action=start')
    expect(options).toMatchObject({ method: 'POST', credentials: 'same-origin', redirect: 'error', headers: { 'X-CSRF-Token': 'csrf-1', 'Idempotency-Key': 'agent-key-1' } })
    await expect(api.stop('r1')).rejects.toMatchObject({ code: 'agent_busy', message: 'Tunggu sebentar.', status: 409 })
    await expect(createAgentApi(() => '', request).stop('r1')).rejects.toMatchObject({ code: 'session_unavailable' })
    expect(request).toHaveBeenCalledTimes(2)
  })
})

describe('Agent output', () => {
  it('renders Markdown without ever creating HTML or links from the text', () => {
    const { container } = render(<AgentMarkdown text={'## Hasil\n<img src=x onerror=alert(1)> [klik](https://evil.example)\n\n1. satu\n2. **dua**\n\n| Pos | Jumlah |\n|---|---:|\n| Cat | Rp500.000 |'} />)
    expect(container.querySelector('img, a')).toBeNull()
    expect(container.querySelectorAll('ol > li')).toHaveLength(2)
    expect(container.querySelector('td.is-number')?.textContent).toBe('Rp500.000')
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>')
  })

  it('writes numbers as numbers and never lets a name become a formula', () => {
    const content: AgentFileContent = {
      format: 'xlsx', title: 'Laporan', subtitle: '2026-12-01 sampai 2026-12-23', data_through: '2026-12-23',
      sections: [{ kind: 'text', title: 'Ringkasan', text: 'Aman' }, { kind: 'table', title: 'Rincian/Data', columns: [{ label: 'Tanggal', type: 'date' }, { label: 'Untuk', type: 'text' }, { label: 'Jumlah', type: 'money' }], rows: [['2026-12-23', '=HYPERLINK("x")', 550000]], totals: [['Total', 550000]] }],
    }
    const files = unzipSync(createAgentXlsx(content))
    const sheet = strFromU8(files['xl/worksheets/sheet1.xml'])
    expect(sheet).toContain('<c r="A5" s="3"><v>46379</v></c>')
    expect(sheet).toContain('<c r="C5" s="4"><v>550000</v></c>')
    expect(sheet).toContain('t="inlineStr"><is><t xml:space="preserve">=HYPERLINK(&quot;x&quot;)')
    expect(sheet).not.toContain('<f>')
    expect(strFromU8(files['xl/workbook.xml'])).toContain('name="Rincian Data"')
    expect(createAgentCsv(content)).toContain('"2026-12-23","\'=HYPERLINK(""x"")",550000')
  })

  it('formats amounts and hides internal references', () => {
    expect(cellLabel(-41500000, 'money')).toBe('-Rp41.500.000')
    expect(readable('Beli cat (T-c335ccfc), 2026-12-23')).toBe('Beli cat, 23 Des 2026')
  })
})
