import type { ProjectDocumentSession } from './projectDocumentApi'
import type { FinanceTransaction } from './financeWorkspace'

export const EVIDENCE_ENDPOINT = '/admin/api/evidence.php'

export interface ProjectTransactionEvidence {
  id: string
  project_id: string
  ledger_source_key: string
  mime_type: 'image/jpeg' | 'image/png' | 'image/webp'
  byte_size: number
  sha256: string
  original_name: string
  created_at: string
  lock_version: number
}

export function projectTransactionEvidenceKey(row: FinanceTransaction): string | null {
  if (row.canonical_transaction_root_id) return `canonical:${row.canonical_transaction_root_id.toLowerCase()}`
  return row.canonical_transaction_id ? null : row.id
}

interface EvidenceApiOptions {
  endpoint?: string
  request?: typeof fetch
  keyFactory?: () => string
}

function uuid(value: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) throw new Error('ID bukti tidak valid.')
  return value.toLowerCase()
}

function key() {
  if (typeof crypto?.randomUUID === 'function') return crypto.randomUUID()
  const bytes = new Uint8Array(24)
  crypto.getRandomValues(bytes)
  return [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('')
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Jawaban server tidak terbaca. Coba lagi.')
  return value as Record<string, unknown>
}

function validateImage(file: File) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size < 1 || file.size > 5 * 1024 * 1024) {
    throw new Error('Foto harus JPEG, PNG, atau WebP, maksimal 5 MB.')
  }
}

function normalize(value: unknown): ProjectTransactionEvidence {
  const row = object(value)
  const mime = row.mime_type
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(String(mime))) throw new Error('Format bukti tidak valid.')
  const size = row.byte_size
  const version = row.lock_version
  if (!Number.isSafeInteger(size) || Number(size) <= 0 || !Number.isSafeInteger(version) || Number(version) < 0) throw new Error('Data foto bukti tidak terbaca.')
  return {
    id: uuid(String(row.id)), project_id: uuid(String(row.project_id)), ledger_source_key: String(row.ledger_source_key),
    mime_type: mime as ProjectTransactionEvidence['mime_type'], byte_size: Number(size), sha256: String(row.sha256),
    original_name: String(row.original_name), created_at: String(row.created_at), lock_version: Number(version),
  }
}

async function jsonResponse(response: Response) {
  const body = object(await response.json())
  if (!response.ok) {
    const error = object(body.error)
    throw new Error(typeof error.message === 'string' ? error.message : 'Foto bukti belum berhasil diproses. Coba lagi.')
  }
  const data = object(body.data)
  return data
}

export function createProjectEvidenceApi(options: EvidenceApiOptions = {}) {
  const endpoint = options.endpoint ?? EVIDENCE_ENDPOINT
  const request = options.request ?? fetch
  const keyFactory = options.keyFactory ?? key
  const sessionHeaders = (session: ProjectDocumentSession) => {
    if (!session.capabilities.documentWrites || session.csrfToken.length < 16) throw new Error('Sesi sudah habis. Muat ulang halaman.')
    const idempotencyKey = keyFactory()
    if (!/^\S{16,128}$/.test(idempotencyKey)) throw new Error('Permintaan tidak dikenali. Muat ulang halaman.')
    return { idempotencyKey, csrf: session.csrfToken }
  }
  const cache = new Map<string, { items: ProjectTransactionEvidence[]; expires: number }>()
  const pending = new Map<string, Promise<ProjectTransactionEvidence[]>>()
  return {
    async list(projectId: string) {
      const cached = cache.get(projectId)
      if (cached && cached.expires > Date.now()) return cached.items
      const existing = pending.get(projectId)
      if (existing) return existing
      const task = (async () => {
      const response = await request(`${endpoint}?action=list&project_id=${encodeURIComponent(uuid(projectId))}`, { credentials: 'same-origin', cache: 'no-store', redirect: 'error', headers: { Accept: 'application/json' } })
      const data = await jsonResponse(response)
      if (!Array.isArray(data.items)) throw new Error('Daftar bukti tidak lengkap.')
      const items = data.items.map(normalize)
      cache.set(projectId, { items, expires: Date.now() + 60_000 })
      return items
      })()
      pending.set(projectId, task)
      try { return await task } finally { pending.delete(projectId) }
    },
    async upload(projectId: string, ledgerSourceKey: string, file: File, session: ProjectDocumentSession) {
      validateImage(file)
      const { idempotencyKey, csrf } = sessionHeaders(session)
      const body = new FormData()
      body.set('ledger_source_key', ledgerSourceKey)
      body.set('evidence', file)
      const response = await request(`${endpoint}?action=upload&project_id=${encodeURIComponent(uuid(projectId))}`, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        headers: { Accept: 'application/json', 'X-CSRF-Token': csrf, 'Idempotency-Key': idempotencyKey }, body,
      })
      const item = normalize(await jsonResponse(response))
      cache.delete(item.project_id)
      return item
    },
    async replace(evidence: ProjectTransactionEvidence, file: File, reason: string, session: ProjectDocumentSession) {
      validateImage(file)
      const cleanReason = reason.trim()
      if (!cleanReason || cleanReason.length > 1000) throw new Error('Alasan perubahan bukti harus diisi.')
      const { idempotencyKey, csrf } = sessionHeaders(session)
      const body = new FormData()
      body.set('expected_version', String(evidence.lock_version))
      body.set('reason', cleanReason)
      body.set('evidence', file)
      const response = await request(`${endpoint}?action=replace&evidence_id=${encodeURIComponent(uuid(evidence.id))}`, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        headers: {
          Accept: 'application/json', 'X-CSRF-Token': csrf,
          'Idempotency-Key': idempotencyKey, 'If-Match': `"${evidence.lock_version}"`,
        }, body,
      })
      const item = normalize(await jsonResponse(response))
      cache.delete(item.project_id)
      return item
    },
    async remove(evidence: ProjectTransactionEvidence, reason: string, session: ProjectDocumentSession) {
      const cleanReason = reason.trim()
      if (!cleanReason || cleanReason.length > 1000) throw new Error('Alasan penghapusan bukti harus diisi.')
      const { idempotencyKey, csrf } = sessionHeaders(session)
      const response = await request(`${endpoint}?action=remove&evidence_id=${encodeURIComponent(uuid(evidence.id))}`, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        headers: {
          Accept: 'application/json', 'Content-Type': 'application/json',
          'X-CSRF-Token': csrf, 'Idempotency-Key': idempotencyKey,
          'If-Match': `"${evidence.lock_version}"`,
        }, body: JSON.stringify({ idempotency_key: idempotencyKey, expected_version: evidence.lock_version, reason: cleanReason }),
      })
      await jsonResponse(response)
      cache.delete(evidence.project_id)
    },
    async download(evidenceId: string) {
      const response = await request(`${endpoint}?action=download&evidence_id=${encodeURIComponent(uuid(evidenceId))}`, { credentials: 'same-origin', cache: 'no-store', redirect: 'error', headers: { Accept: 'image/jpeg, image/png, image/webp' } })
      if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) throw new Error('Bukti belum bisa dibuka.')
      return response.blob()
    },
  }
}

export type ProjectEvidenceApi = ReturnType<typeof createProjectEvidenceApi>
