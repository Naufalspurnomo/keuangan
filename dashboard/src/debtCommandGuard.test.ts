import { describe, expect, it, vi } from 'vitest'
import { DebtWriteError } from './debtApi'
import { DebtCommandGuard } from './debtCommandGuard'

const session = { csrfToken: 'csrf', writesEnabled: true, canonicalWritesEnabled: true, debtWritesEnabled: true }

describe('debt command guard', () => {
  it('retries the exact command after an uncertain response and blocks a different command', async () => {
    const guard = new DebtCommandGuard()
    const submit = vi.fn().mockRejectedValueOnce(new DebtWriteError('offline', { code: 'network_error', uncertain: true })).mockResolvedValueOnce({ debt: { id: 'id', version: 1, status: 'open' }, duplicate: true })
    const factory = vi.fn(() => ({ submit }))
    await expect(guard.submit('original', factory, session)).rejects.toMatchObject({ uncertain: true })
    await expect(guard.submit('different', factory, session)).rejects.toMatchObject({ uncertain: true })
    await expect(guard.submit('original', factory, session)).resolves.toMatchObject({ duplicate: true })
    expect(factory).toHaveBeenCalledTimes(1)
    expect(submit).toHaveBeenCalledTimes(2)
  })
})
