import type { DebtMutationResult } from './debtApi'
import type { TransactionWriteSession } from './transactionApi'
import { PendingWriteGuard, type PendingWriteStorage } from './pendingWriteGuard'

type DebtCommand = { submit: (session: TransactionWriteSession) => Promise<DebtMutationResult> }

/**
 * Durable guard for debt writes. Keeps the exact idempotency key and command
 * signature across page reloads so a retry of an unconfirmed debt posting
 * reuses the same key instead of risking a duplicate.
 */
export class DebtCommandGuard extends PendingWriteGuard {
  constructor(storage?: PendingWriteStorage) {
    super('debt', storage)
  }
}

