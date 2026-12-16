import type { Transaction } from './types'

export const cashIn = (row: Transaction) => row.transaction_type === 'Pemasukan' ? row.amount : 0
export const cashOut = (row: Transaction) => (row.transaction_type === 'Pengeluaran' ? row.amount : 0) + (row.admin_fee ?? 0)
