import { useState } from 'react'
import { useNotification } from './Notifications'
import type { PresensiRecord } from './ProjectPresensiPanel'

export default function PresensiExportActions({ getRecords, scope, disabledReason }: {
  getRecords: () => Promise<readonly PresensiRecord[]>
  scope: string
  disabledReason?: string
}) {
  const [busy, setBusy] = useState(false)
  const notify = useNotification()
  async function download(format: 'xlsx' | 'pdf') {
    if (busy || disabledReason) return
    setBusy(true)
    try {
      const records = await getRecords()
      if (!records.length) throw new Error('Tidak ada sesi untuk diekspor.')
      const { createAttendancePdf, createAttendanceXlsx, downloadAttendanceFile } = await import('./presensiExport')
      const bytes = format === 'xlsx' ? createAttendanceXlsx(records, scope) : await createAttendancePdf(records, scope)
      downloadAttendanceFile(bytes, 'rekap-presensi.' + format,
        format === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/pdf')
      notify(`Rekap presensi (${format === 'xlsx' ? 'Excel' : 'PDF'}) disiapkan.`, 'success')
    } catch (reason) {
      notify(reason instanceof Error ? reason.message : 'Ekspor belum berhasil. Coba lagi.', 'error')
    } finally { setBusy(false) }
  }
  return <div className="presensi-export">
    <div className="presensi-export-buttons">
      <button type="button" className="secondary-button" disabled={busy || !!disabledReason} onClick={() => void download('xlsx')}>Ekspor Excel</button>
      <button type="button" className="secondary-button" disabled={busy || !!disabledReason} onClick={() => void download('pdf')}>Ekspor PDF</button>
    </div>
    {busy && <span role="status">Menyiapkan ekspor…</span>}
    {disabledReason && <span>{disabledReason}</span>}
  </div>
}
