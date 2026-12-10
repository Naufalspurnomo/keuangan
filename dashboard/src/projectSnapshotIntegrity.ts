import type { DashboardSnapshot } from './snapshot'
import { normalizeCanonicalPair } from './transactionMappings'

type ProjectIdentity = { id: string; wallet: string; company: string }
export type ProjectIntegrityResult = { ok: true } | { ok: false; pending: true } | { ok: false; pending: false; message: string }

const pending = (): ProjectIntegrityResult => ({ ok: false, pending: true })
const unavailable = (): ProjectIntegrityResult => ({ ok: false, pending: false, message: 'Rincian kas belum dapat diverifikasi. Muat ulang data atau periksa transaksi Project.' })
const mismatch = (): ProjectIntegrityResult => ({ ok: false, pending: false, message: 'Jurnal kas dan rincian transaksi Project belum cocok. Periksa transaksi dan biaya admin sebelum menggunakan angka Project.' })
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/** Do not present a partial or unreconciled live snapshot as a financial statement. */
export function projectSnapshotIntegrity(project: ProjectIdentity, snapshot: DashboardSnapshot | undefined, refreshError: Error | null | undefined): ProjectIntegrityResult {
  // Still loading: nothing has failed yet, so never flash an error at the user.
  if (!snapshot && !refreshError) return pending()
  if (!snapshot || refreshError || !snapshot.meta || !snapshot.meta.data_completeness || !Array.isArray(snapshot.project_summaries) || !Array.isArray(snapshot.transactions)
      || snapshot.meta.source !== 'Hollawall PostgreSQL canonical ledger' || snapshot.meta.freshness !== 'fresh'
      || (snapshot.meta.source_status !== undefined && snapshot.meta.source_status !== 'live')
      || snapshot.meta.data_completeness.invalid_rows !== 0 || snapshot.meta.data_completeness.completeness_pct !== 100
      || typeof project.wallet !== 'string' || typeof project.company !== 'string') return unavailable()
  const summaries = snapshot.project_summaries.filter((item) => item.project_id === project.id)
  if (summaries.length !== 1) return unavailable()
  const summary = summaries[0]
  if (summary.cash_postings_reconciled === false) return mismatch()
  if (summary.cash_postings_reconciled !== true || !Number.isSafeInteger(summary.transaction_count) || !Number.isSafeInteger(summary.net_cashflow)) return unavailable()
  const pair = normalizeCanonicalPair(project.wallet, project.company)
  if (typeof summary.wallet !== 'string' || typeof summary.company !== 'string') return unavailable()
  const summaryPair = normalizeCanonicalPair(summary.wallet, summary.company)
  if (!pair || !summaryPair || pair.wallet !== summaryPair.wallet || pair.company !== summaryPair.company) return unavailable()
  const rows = snapshot.transactions.filter((row) => row.project_id === project.id)
  if (rows.length !== summary.transaction_count) return unavailable()
  const sources = new Set<string>()
  const identities = new Set<string>()
  let net = 0
  for (const row of rows) {
    if (typeof row.wallet !== 'string' || typeof row.company !== 'string') return unavailable()
    const rowPair = normalizeCanonicalPair(row.wallet, row.company)
    const fee = row.admin_fee ?? 0
    if (row.scope !== 'project' || row.internal_movement || !rowPair || rowPair.wallet !== pair.wallet || rowPair.company !== pair.company
        || !['Pemasukan', 'Pengeluaran'].includes(row.transaction_type) || !Number.isSafeInteger(row.amount) || row.amount <= 0
        || !Number.isSafeInteger(fee) || fee < 0 || !row.source_key || sources.has(row.source_key)
        || typeof row.canonical_transaction_id !== 'string' || !UUID.test(row.canonical_transaction_id) || identities.has(row.canonical_transaction_id.toLowerCase())
        || !Number.isSafeInteger(row.transaction_version) || Number(row.transaction_version) < 1) return unavailable()
    sources.add(row.source_key)
    identities.add(row.canonical_transaction_id.toLowerCase())
    net += (row.transaction_type === 'Pemasukan' ? row.amount : -row.amount) - fee
    if (!Number.isSafeInteger(net)) return unavailable()
  }
  return net === summary.net_cashflow ? { ok: true } : mismatch()
}
