import type { TransactionWriteSession } from './transactionApi'

/**
 * Durable guard for financial write commands whose outcome may be unknown
 * (network drop, timeout 408, 5xx, unreadable response).
 *
 * The risk this closes: a write can be accepted by the server while the
 * browser never receives the confirmation. If the operator reloads or
 * reopens the page, the in-memory retry identity used to be lost, so the
 * next submit generated a *new* idempotency key and could duplicate a
 * financial posting. This guard persists the exact idempotency key and the
 * command signature in sessionStorage (per tab) so that resubmitting the
 * same form after a reload reuses the same key and the server can dedupe.
 */

export interface PendingWriteStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export interface PendingWriteCommand<T> {
  submit: (session: TransactionWriteSession) => Promise<T>
}

export interface PendingWriteRecord {
  scope: string
  signature: string
  idempotencyKey: string
  createdAt: number
}

export class PendingWriteError extends Error {
  readonly code = 'outcome_unknown'
  readonly uncertain = true
  constructor(message: string) {
    super(message)
    this.name = 'PendingWriteError'
  }
}

const STORAGE_PREFIX = 'hollawall.pending-write.'
const KEY_PATTERN = /^\S{16,128}$/
/** A forgotten entry must not block new writes forever; the server dedupes within this window. */
const PENDING_WRITE_TTL_MS = 24 * 60 * 60 * 1000

export const PENDING_WRITE_SCOPES = [
  { scope: 'transaction-create', label: 'Pencatatan transaksi' },
  { scope: 'transaction-mutation', label: 'Koreksi/pembalikan transaksi' },
  { scope: 'debt', label: 'Pencatatan hutang' },
] as const

export type PendingWriteScope = (typeof PENDING_WRITE_SCOPES)[number]['scope']

type Listener = () => void
const listeners = new Set<Listener>()
function emit() {
  for (const listener of listeners) listener()
}

/** Subscribe to pending-write changes so the notice can update live. */
export function subscribePendingWrites(listener: Listener): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function memoryStorage(): PendingWriteStorage {
  const map = new Map<string, string>()
  return {
    getItem: (key) => (map.has(key) ? map.get(key)! : null),
    setItem: (key, value) => { map.set(key, value) },
    removeItem: (key) => { map.delete(key) },
  }
}

let fallbackStorage: PendingWriteStorage | null = null
function defaultStorage(): PendingWriteStorage {
  // localStorage survives a tab close/reopen (the requirement covers "closed"),
  // while still being cleared by browser data controls. Fall back gracefully.
  for (const candidate of ['localStorage', 'sessionStorage'] as const) {
    try {
      const store = typeof window !== 'undefined' ? window[candidate] : undefined
      if (store) {
        const probe = '__hollawall_probe__'
        store.setItem(probe, '1')
        store.removeItem(probe)
        return store
      }
    } catch {
      /* storage unavailable (privacy mode, quota) — try the next option */
    }
  }
  fallbackStorage ??= memoryStorage()
  return fallbackStorage
}

export function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(24)
    crypto.getRandomValues(bytes)
    return [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('')
  }
  throw new PendingWriteError('Tidak dapat membuat kunci idempotensi yang aman di peramban ini.')
}

/** Deterministic signature so the same form data yields the same string across reloads. */
export function canonicalSignature(value: unknown): string {
  return JSON.stringify(sortValue(value))
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue)
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return Object.keys(record)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        if (record[key] !== undefined) acc[key] = sortValue(record[key])
        return acc
      }, {})
  }
  return value
}
function isUncertain(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'uncertain' in error && (error as { uncertain?: unknown }).uncertain === true)
}



export class PendingWriteGuard {
  private readonly storageKey: string
  private readonly storage: PendingWriteStorage
  private cached: PendingWriteCommand<unknown> | null = null
  private cachedSignature: string | null = null

  constructor(readonly scope: PendingWriteScope | string, storage?: PendingWriteStorage) {
    this.storageKey = `${STORAGE_PREFIX}${scope}`
    this.storage = storage ?? defaultStorage()
  }

  /** Read the persisted pending record for this scope, if any. */
  peek(): PendingWriteRecord | null {
    const raw = this.storage.getItem(this.storageKey)
    if (!raw) return null
    try {
      const value = JSON.parse(raw) as Partial<PendingWriteRecord>
      if (typeof value.signature !== 'string' || typeof value.idempotencyKey !== 'string' || !KEY_PATTERN.test(value.idempotencyKey)) {
        this.storage.removeItem(this.storageKey)
        return null
      }
      const createdAt = typeof value.createdAt === 'number' ? value.createdAt : 0
      if (createdAt > 0 && Date.now() - createdAt > PENDING_WRITE_TTL_MS) {
        this.storage.removeItem(this.storageKey)
        return null
      }
      return {
        scope: this.scope,
        signature: value.signature,
        idempotencyKey: value.idempotencyKey,
        createdAt,
      }
    } catch {
      this.storage.removeItem(this.storageKey)
      return null
    }
  }

  /** Clear the pending record once the operator has verified the outcome in history. */
  discard(): void {
    this.cached = null
    this.cachedSignature = null
    if (this.storage.getItem(this.storageKey) !== null) {
      this.storage.removeItem(this.storageKey)
      emit()
    }
  }

  async submit<T>(
    signature: string,
    makeCommand: (idempotencyKey: string) => PendingWriteCommand<T>,
    session: TransactionWriteSession,
  ): Promise<T> {
    let record = this.peek()
    if (record && record.signature !== signature) {
      throw new PendingWriteError(
        'Pencatatan sebelumnya belum pasti hasilnya. Coba lagi dengan isian yang sama, atau periksa riwayat lalu tandai sudah diperiksa sebelum membuat perubahan lain.',
      )
    }
    if (!record) {
      record = { scope: this.scope, signature, idempotencyKey: generateIdempotencyKey(), createdAt: Date.now() }
      this.storage.setItem(this.storageKey, JSON.stringify(record))
      emit()
    }
    if (!this.cached || this.cachedSignature !== signature) {
      this.cached = makeCommand(record.idempotencyKey) as PendingWriteCommand<unknown>
      this.cachedSignature = signature
    }
    try {
      const result = (await this.cached.submit(session)) as T
      this.discard()
      return result
    } catch (error) {
      if (!isUncertain(error)) this.discard()
      throw error
    }
  }
}

/** Snapshot of every pending scope, for the notice banner. */
export function pendingWritesSnapshot(storage?: PendingWriteStorage): PendingWriteRecord[] {
  const store = storage ?? defaultStorage()
  const records: PendingWriteRecord[] = []
  for (const entry of PENDING_WRITE_SCOPES) {
    const raw = store.getItem(`${STORAGE_PREFIX}${entry.scope}`)
    if (!raw) continue
    try {
      const value = JSON.parse(raw) as Partial<PendingWriteRecord>
      if (typeof value.signature === 'string' && typeof value.idempotencyKey === 'string' && KEY_PATTERN.test(value.idempotencyKey)) {
        const createdAt = typeof value.createdAt === 'number' ? value.createdAt : 0
        if (createdAt > 0 && Date.now() - createdAt > PENDING_WRITE_TTL_MS) continue
        records.push({ scope: entry.scope, signature: value.signature, idempotencyKey: value.idempotencyKey, createdAt })
      }
    } catch {
      /* ignore unreadable entry; guard clears it on next submit */
    }
  }
  return records
}

/** Stable string key for useSyncExternalStore. */
export function pendingWritesKey(storage?: PendingWriteStorage): string {
  return pendingWritesSnapshot(storage).map((record) => record.scope).join(',')
}

export function discardPendingWrite(scope: string, storage?: PendingWriteStorage): void {
  const store = storage ?? defaultStorage()
  store.removeItem(`${STORAGE_PREFIX}${scope}`)
  emit()
}

