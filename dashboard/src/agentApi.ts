const ENDPOINT = '/admin/api/agent.php'

export type AgentApiType = 'chat_completions' | 'responses'
export type AgentRunStatus = 'queued' | 'running' | 'awaiting' | 'executing' | 'done' | 'failed' | 'stopped'

export interface AgentProvider {
  id: string
  name: string
  prefix: string
  api_type: AgentApiType
  base_url: string
  has_key: boolean
  key_hint: string | null
  model: string | null
  models: string[]
  supports_tools: boolean | null
  checked_at: string | null
  active: boolean
  encrypted_transport: boolean
}
export interface AgentConversation { id: string; title: string; updated_at: string }
export interface AgentMemory { id: string; content: string; created_at: string }
export interface AgentState {
  providers: AgentProvider[]
  ready: boolean
  conversations: AgentConversation[]
  memories: AgentMemory[]
  active_run: { id: string; conversation_id: string } | null
  writes_enabled: boolean
}
export interface AgentStep { label: string; detail?: string | null; kind?: string; ok?: boolean }
export interface AgentPlanAction {
  jenis: string
  label: string
  fields: Array<[string, string]>
  warnings: string[]
  status: 'menunggu' | 'berhasil' | 'gagal' | 'tidak_pasti' | 'dilewati'
  pesan?: string | null
  nomor?: string | null
}
export interface AgentPlan {
  judul: string
  status: 'menunggu' | 'disimpan' | 'selesai' | 'gagal' | 'dibatalkan' | 'diganti'
  butuh_hapus: boolean
  aksi: AgentPlanAction[]
}
export interface AgentFileCard { position: number; format: 'pdf' | 'xlsx' | 'csv'; title: string; subtitle?: string | null; rows?: number }
export interface AgentRun {
  id: string
  conversation_id: string
  prompt: string
  status: AgentRunStatus
  steps: AgentStep[]
  plans: AgentPlan[]
  files: AgentFileCard[]
  answer: string | null
  error: string | null
  unverified: string[]
  live: string | null
  model: string | null
  created_at: string
  updated_at: string
}
export type AgentColumnType = 'text' | 'date' | 'number' | 'money'
export type AgentCell = string | number | null
export type AgentFileSection =
  | { kind: 'text'; title?: string | null; text: string }
  | { kind: 'table'; title?: string | null; columns: Array<{ label: string; type: AgentColumnType }>; rows: AgentCell[][]; totals?: Array<[string, AgentCell]> }
export interface AgentFileContent {
  format: 'pdf' | 'xlsx' | 'csv'
  title: string
  subtitle?: string | null
  sections: AgentFileSection[]
  data_through?: string | null
}
export interface ProviderInput {
  id?: string | null
  name: string
  prefix: string
  api_type: AgentApiType
  base_url: string
  api_key: string
  model: string
}
export interface ProviderCheck { models: string[]; supports_tools: boolean | null }

export class AgentApiError extends Error {
  readonly code: string
  readonly status?: number
  constructor(message: string, code: string, status?: number) {
    super(message)
    this.name = 'AgentApiError'
    this.code = code
    this.status = status
  }
}

export interface AgentApi {
  state(): Promise<AgentState>
  conversation(id: string): Promise<{ runs: AgentRun[] }>
  run(id: string): Promise<AgentRun>
  file(runId: string, position: number): Promise<AgentFileContent>
  /** The key makes a repeated send of the same message land on the same run. */
  start(prompt: string, conversationId: string | null, key: string): Promise<AgentRun>
  stop(id: string): Promise<AgentRun>
  confirm(id: string, confirmation?: string): Promise<AgentRun>
  cancel(id: string): Promise<AgentRun>
  retry(id: string): Promise<AgentRun>
  deleteConversation(id: string): Promise<unknown>
  deleteMemory(id: string): Promise<unknown>
  checkProvider(input: ProviderInput): Promise<ProviderCheck>
  saveProvider(input: ProviderInput): Promise<AgentProvider>
  activateProvider(id: string, model: string): Promise<AgentProvider>
  deleteProvider(id: string): Promise<unknown>
}

export const agentKey = () => `agent-${crypto.randomUUID()}`

export function createAgentApi(csrfToken: () => string, request: typeof fetch = (...args) => fetch(...args)): AgentApi {
  async function call<T>(action: string, query: Record<string, string> = {}, body?: object, key = agentKey()): Promise<T> {
    const url = `${ENDPOINT}?${new URLSearchParams({ action, ...query })}`
    if (body && !csrfToken()) throw new AgentApiError('Sesi admin belum siap. Muat ulang dashboard.', 'session_unavailable')
    let response: Response
    try {
      response = await request(url, {
        method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        headers: body
          ? { Accept: 'application/json', 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken(), 'Idempotency-Key': key }
          : { Accept: 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
    } catch {
      throw new AgentApiError('Koneksi terputus. Periksa internet, lalu coba lagi.', 'network_error')
    }
    const payload = await response.json().catch(() => null) as { data?: T; error?: { code?: string; message?: string } } | null
    if (!response.ok || !payload?.data) {
      throw new AgentApiError(payload?.error?.message || 'Agent belum bisa dihubungi. Coba lagi sebentar.', payload?.error?.code || 'request_failed', response.status)
    }
    return payload.data
  }
  const onRun = (action: string) => (id: string) => call<AgentRun>(action, { id }, {})
  return {
    state: () => call('state'),
    conversation: (id) => call('conversation', { id }),
    run: (id) => call('run', { id }),
    file: (id, position) => call('file', { id, position: String(position) }),
    start: (prompt, conversationId, key) => call('start', {}, { prompt, conversation_id: conversationId }, key),
    stop: onRun('stop'),
    confirm: (id, confirmation) => call('confirm', { id }, confirmation ? { confirmation } : {}),
    cancel: onRun('cancel'),
    retry: onRun('retry'),
    deleteConversation: (id) => call('conversation-delete', { id }, {}),
    deleteMemory: (id) => call('memory-delete', { id }, {}),
    checkProvider: ({ id, base_url, api_type, api_key, model }) => call('provider-check', {}, { id: id ?? null, base_url, api_type, api_key, model }),
    saveProvider: (input) => call('provider-save', {}, { ...input, id: input.id ?? null }),
    activateProvider: (id, model) => call('provider-activate', { id }, { model }),
    deleteProvider: (id) => call('provider-delete', { id }, {}),
  }
}
