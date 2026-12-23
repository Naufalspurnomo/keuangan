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

  return <section className="pending-write-notice" role="status" aria-live="polite" aria-label="Belum pasti tersimpan">
    <AlertTriangle size={20} aria-hidden="true" className="pending-write-notice-icon" />
    <div className="pending-write-notice-body">
      <p className="pending-write-notice-title">Ada catatan yang belum pasti tersimpan</p>
      <p>Simpan lagi dengan isian yang sama, tidak akan tercatat dua kali. Atau cek riwayatnya dulu, lalu tandai sudah dicek.</p>
      <ul>
        {records.map((record) => <li key={record.scope}>
          <span>{LABELS.get(record.scope) ?? record.scope}</span>
          <button type="button" className="secondary-button" onClick={() => discardPendingWrite(record.scope)}>Sudah saya cek</button>
        </li>)}
      </ul>
    </div>
  </section>
}
