import { describe, expect, it, vi } from 'vitest'
import {
  PendingWriteError,
  PendingWriteGuard,
  canonicalSignature,
  discardPendingWrite,
  pendingWritesSnapshot,
  type PendingWriteStorage,
} from './pendingWriteGuard'

function memoryStorage(): PendingWriteStorage {
  const map = new Map<string, string>()
  return {
    getItem: (key) => (map.has(key) ? map.get(key)! : null),
    setItem: (key, value) => { map.set(key, value) },
    removeItem: (key) => { map.delete(key) },
  }
}

const session = { csrfToken: 'csrf-token-0000000001', writesEnabled: true, canonicalWritesEnabled: true, debtWritesEnabled: true }

describe('durable pending write guard', () => {
  it('clears the pending record after a successful submit', async () => {
    const storage = memoryStorage()
    const first = new PendingWriteGuard('transaction-create', storage)
    const keys: string[] = []
    const command = (key: string) => ({ submit: vi.fn(async () => { keys.push(key); return 'ok' }) })

    await expect(first.submit('sig', command, session)).resolves.toBe('ok')
    expect(keys).toHaveLength(1)
    // success clears the pending record
    expect(pendingWritesSnapshot(storage)).toHaveLength(0)
  })

  it('keeps the same key across a simulated reload when the outcome is uncertain', async () => {
    const storage = memoryStorage()
    const first = new PendingWriteGuard('transaction-create', storage)
    const firstKeys: string[] = []
    const firstSubmit = vi.fn(async () => { throw new PendingWriteError('offline') })
    await expect(first.submit('sig', (key) => { firstKeys.push(key); return { submit: firstSubmit } }, session)).rejects.toMatchObject({ uncertain: true })
    expect(firstKeys).toHaveLength(1)

    // Reload: new guard instance, same tab storage
    const reloaded = new PendingWriteGuard('transaction-create', storage)
    const reloadKeys: string[] = []
    const reloadSubmit = vi.fn(async () => ({ duplicate: true }))
    await expect(reloaded.submit('sig', (key) => { reloadKeys.push(key); return { submit: reloadSubmit } }, session)).resolves.toMatchObject({ duplicate: true })

    expect(reloadKeys).toEqual(firstKeys)
    expect(pendingWritesSnapshot(storage)).toHaveLength(0)
  })

  it('blocks a different command while a pending outcome is unresolved', async () => {
    const storage = memoryStorage()
    const guard = new PendingWriteGuard('debt', storage)
    const factory = vi.fn(() => ({ submit: vi.fn(async () => { throw new PendingWriteError('offline') }) }))
    await expect(guard.submit('original', factory, session)).rejects.toMatchObject({ uncertain: true })
    await expect(guard.submit('different', factory, session)).rejects.toBeInstanceOf(PendingWriteError)
    expect(factory).toHaveBeenCalledTimes(1)
  })

  it('clears on a definite failure so the next attempt gets a fresh key', async () => {
    const storage = memoryStorage()
    const guard = new PendingWriteGuard('transaction-create', storage)
    const keys: string[] = []
    const failing = (key: string) => { keys.push(key); return { submit: vi.fn(async () => { throw new Error('rejected') }) } }
    await expect(guard.submit('sig', failing, session)).rejects.toThrow('rejected')
    expect(pendingWritesSnapshot(storage)).toHaveLength(0)

    const succeeding = (key: string) => { keys.push(key); return { submit: vi.fn(async () => 'ok') } }
    await expect(guard.submit('sig', succeeding, session)).resolves.toBe('ok')
    expect(keys).toHaveLength(2)
    expect(keys[0]).not.toBe(keys[1])
  })

  it('reuses the cached command for an in-session retry without rebuilding it', async () => {
    const storage = memoryStorage()
    const guard = new PendingWriteGuard('transaction-mutation', storage)
    const submit = vi.fn()
      .mockRejectedValueOnce(new PendingWriteError('timeout'))
      .mockResolvedValueOnce('done')
    const factory = vi.fn(() => ({ submit }))
    await expect(guard.submit('sig', factory, session)).rejects.toMatchObject({ uncertain: true })
    await expect(guard.submit('sig', factory, session)).resolves.toBe('done')
    expect(factory).toHaveBeenCalledTimes(1)
    expect(submit).toHaveBeenCalledTimes(2)
  })

  it('discard clears the persisted pending record', async () => {
    const storage = memoryStorage()
    const guard = new PendingWriteGuard('debt', storage)
    await expect(guard.submit('sig', () => ({ submit: vi.fn(async () => { throw new PendingWriteError('x') }) }), session)).rejects.toBeInstanceOf(PendingWriteError)
    expect(pendingWritesSnapshot(storage)).toHaveLength(1)
    guard.discard()
    expect(pendingWritesSnapshot(storage)).toHaveLength(0)
  })

  it('discardPendingWrite clears a specific scope', async () => {
    const storage = memoryStorage()
    const a = new PendingWriteGuard('transaction-create', storage)
    const b = new PendingWriteGuard('debt', storage)
    const fail = () => ({ submit: vi.fn(async () => { throw new PendingWriteError('x') }) })
    await expect(a.submit('a', fail, session)).rejects.toBeInstanceOf(PendingWriteError)
    await expect(b.submit('b', fail, session)).rejects.toBeInstanceOf(PendingWriteError)
    expect(pendingWritesSnapshot(storage)).toHaveLength(2)
    discardPendingWrite('debt', storage)
    expect(pendingWritesSnapshot(storage).map((record) => record.scope)).toEqual(['transaction-create'])
  })

  it('ignores and clears a corrupt stored record', () => {
    const storage = memoryStorage()
    storage.setItem('hollawall.pending-write.debt', '{not json')
    const guard = new PendingWriteGuard('debt', storage)
    expect(guard.peek()).toBeNull()
    expect(storage.getItem('hollawall.pending-write.debt')).toBeNull()
  })

  it('treats an expired pending record as absent so new writes are not blocked', () => {
    const storage = memoryStorage()
    storage.setItem('hollawall.pending-write.debt', JSON.stringify({
      signature: 'old',
      idempotencyKey: 'abcdefghijklmnop1234',
      createdAt: Date.now() - 25 * 60 * 60 * 1000,
    }))
    const guard = new PendingWriteGuard('debt', storage)
    expect(guard.peek()).toBeNull()
    expect(storage.getItem('hollawall.pending-write.debt')).toBeNull()
    expect(pendingWritesSnapshot(storage)).toHaveLength(0)
  })

  it('produces an order-independent signature', () => {
    expect(canonicalSignature({ b: 2, a: 1 })).toBe(canonicalSignature({ a: 1, b: 2 }))
    expect(canonicalSignature({ a: 1, b: undefined })).toBe(canonicalSignature({ a: 1 }))
  })
})
