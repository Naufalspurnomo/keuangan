import { useEffect, useRef } from 'react'
import { AlertTriangle, CheckCircle2, CircleSlash, RefreshCw } from 'lucide-react'

import { useNotification } from './Notifications'
import type { SheetsSync } from './types'

const TIME = new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' })
const DATE_TIME = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' })
const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' })

function syncTime(value: string | null, now = new Date()): string | null {
  if (!value) return null
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return null
  return (DAY.format(parsed) === DAY.format(now) ? TIME : DATE_TIME).format(parsed)
}

export default function SheetsSyncStatus({ sync }: { sync?: SheetsSync | null }) {
  const notify = useNotification()
  const previous = useRef<SheetsSync['status'] | undefined>(undefined)
  const status = sync?.status
  useEffect(() => {
    if (!status) return
    const before = previous.current
    if (status === 'failed' && before !== 'failed') {
      notify('Sinkronisasi Spreadsheets gagal. Data di dashboard tetap aman dan akan dicoba lagi otomatis.', 'warning', { source: 'sheets-sync' })
    } else if (status === 'synced' && before === 'failed') {
      notify('Spreadsheets kembali tersinkron.', 'success', { source: 'sheets-sync' })
    }
    // Status antara tidak menghapus ingatan bahwa sinkronisasi terakhir gagal.
    if (status !== 'pending' || before === undefined) previous.current = status
  }, [status, notify])

  if (!sync) return null
  const time = syncTime(sync.last_synced_at)
  const [Icon, label, detail] = {
    synced: [CheckCircle2, 'Spreadsheets', time ? `Sinkron terakhir ${time} WIB` : 'Tersinkron'],
    pending: [RefreshCw, 'Spreadsheets', 'Menyinkronkan…'],
    failed: [AlertTriangle, 'Spreadsheets gagal sinkron', time ? `Terakhir berhasil ${time} WIB` : 'Belum pernah berhasil'],
    disabled: [CircleSlash, 'Spreadsheets', 'Sinkronisasi tidak aktif'],
  }[sync.status] as [typeof CheckCircle2, string, string]
  return <div className={`sheets-sync is-${sync.status}`} role="group" aria-label={`${label}: ${detail}`} title={`${label} · ${detail}`}>
    <Icon size={16} aria-hidden="true" /><span><strong>{label}</strong><small>{detail}</small></span>
  </div>
}
