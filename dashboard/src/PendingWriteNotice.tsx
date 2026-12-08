import { useEffect, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import {
  PENDING_WRITE_SCOPES,
  discardPendingWrite,
  pendingWritesSnapshot,
  subscribePendingWrites,
  type PendingWriteRecord,
} from './pendingWriteGuard'

const LABELS = new Map<string, string>(PENDING_WRITE_SCOPES.map((entry) => [entry.scope, entry.label]))

/**
 * Shown after a reload when a financial write's outcome was never confirmed.
 * The persisted idempotency key makes "kirim ulang isian yang sama" safe; this
 * banner gives the operator a clear way to clear a stale entry once they have
 * verified the result in the transaction history.
 */
export default function PendingWriteNotice() {
  const [records, setRecords] = useState<PendingWriteRecord[]>(() => pendingWritesSnapshot())

  useEffect(() => {
    const sync = () => setRecords(pendingWritesSnapshot())
    sync()
    return subscribePendingWrites(sync)
  }, [])

  if (records.length === 0) return null

  return <section className="pending-write-notice" role="status" aria-live="polite" aria-label="Pencatatan belum pasti">
    <AlertTriangle size={20} aria-hidden="true" className="pending-write-notice-icon" />
    <div className="pending-write-notice-body">
      <p className="pending-write-notice-title">Ada pencatatan yang statusnya belum pasti</p>
      <p>Kirim ulang isian yang sama untuk mencoba lagi dengan aman (kunci yang sama dipakai ulang), atau periksa riwayat lalu tandai sudah diperiksa.</p>
      <ul>
        {records.map((record) => <li key={record.scope}>
          <span>{LABELS.get(record.scope) ?? record.scope}</span>
          <button type="button" className="secondary-button" onClick={() => discardPendingWrite(record.scope)}>Tandai sudah diperiksa</button>
        </li>)}
      </ul>
    </div>
  </section>
}
