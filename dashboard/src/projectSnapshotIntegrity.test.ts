import { describe, expect, it } from 'vitest'
import { projectSnapshotIntegrity } from './projectSnapshotIntegrity'
import { validLiveSnapshot } from './liveSnapshot.test'

const project = { id: '00000000-0000-4000-8000-000000000101', wallet: 'CV HB(101)', company: 'HOLLA' }
const transactionId = '00000000-0000-4000-8000-000000000201'

function snapshot() {
  const value = validLiveSnapshot()
  value.meta = { ...value.meta, source: 'Hollawall PostgreSQL canonical ledger', freshness: 'fresh', data_completeness: { valid_rows: 1, invalid_rows: 0, completeness_pct: 100 } }
  value.transactions = [{ id: 1, source_key: 'tx-1', transaction_date: '2026-11-01', transaction_type: 'Pemasukan', amount: 1000, admin_fee: 10, wallet: project.wallet, company: project.company, project: 'Project', project_id: project.id, scope: 'project', canonical_transaction_id: transactionId, transaction_version: 1 }]
  value.project_summaries = [{ name: 'Project', project_id: project.id, wallet: project.wallet, company: project.company, transaction_count: 1, net_cashflow: 990, cash_postings_reconciled: true }]
  return value
}

describe('projectSnapshotIntegrity', () => {
  it('accepts a complete matching canonical snapshot including incoming admin fees', () => {
    expect(projectSnapshotIntegrity(project, snapshot(), null)).toEqual({ ok: true })
  })
  it('stays neutral while the snapshot is still loading instead of flashing an error', () => {
    expect(projectSnapshotIntegrity(project, undefined, null)).toEqual({ ok: false, pending: true })
    expect(projectSnapshotIntegrity(project, undefined, undefined)).toEqual({ ok: false, pending: true })
  })
  it('rejects incomplete, old, or unverified snapshots instead of presenting totals as final', () => {
    const missing = snapshot(); missing.project_summaries[0].cash_postings_reconciled = undefined
    const mismatch = snapshot(); mismatch.project_summaries[0].cash_postings_reconciled = false
    const short = snapshot(); short.transactions = []
    const wrongNet = snapshot(); wrongNet.project_summaries[0].net_cashflow = 1000
    const stale = snapshot(); stale.meta.freshness = 'stale'
    const degraded = snapshot(); degraded.meta.source_status = 'degraded'
    const unknownCompany = snapshot(); unknownCompany.project_summaries[0].company = 'Unit baru'
    const duplicate = snapshot(); duplicate.transactions.push({ ...duplicate.transactions[0] }); duplicate.project_summaries[0].transaction_count = 2
    for (const value of [missing, mismatch, short, wrongNet, stale, degraded, unknownCompany, duplicate]) {
      expect(projectSnapshotIntegrity(project, value, null).ok).toBe(false)
    }
    expect(projectSnapshotIntegrity(project, snapshot(), new Error('offline')).ok).toBe(false)
  })
})
