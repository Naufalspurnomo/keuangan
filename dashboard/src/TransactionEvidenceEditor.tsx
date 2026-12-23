import { useEffect, useState } from 'react'
import type { FinanceTransaction } from './financeWorkspace'
import DeleteConfirmationDialog from './DeleteConfirmationDialog'
import { useNotification } from './Notifications'
import { compressEvidenceImage } from './evidenceImage'
import { projectTransactionEvidenceKey, type ProjectEvidenceApi, type ProjectTransactionEvidence } from './projectEvidenceApi'
import type { ProjectDocumentSession } from './projectDocumentApi'

export default function TransactionEvidenceEditor({ row, api, session }: { row: FinanceTransaction; api: ProjectEvidenceApi; session: ProjectDocumentSession }) {
  const [item, setItem] = useState<ProjectTransactionEvidence | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [reloadKey, setReloadKey] = useState(0)
  const [confirmingRemoval, setConfirmingRemoval] = useState(false)
  const notify = useNotification()
  const key = projectTransactionEvidenceKey(row)
  const load = async () => {
    const items = await api.list(row.project_id ?? '')
    setItem(items.find(value => value.ledger_source_key === key) ?? null)
  }
  useEffect(() => {
    let active = true
    setBusy(true)
    setError('')
    api.list(row.project_id ?? '').then(items => { if (active) setItem(items.find(value => value.ledger_source_key === key) ?? null) }).catch(reason => { if (active) setError(reason instanceof Error ? reason.message : 'Bukti gagal dimuat.') }).finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [api, row.project_id, key, reloadKey])
  const change = async (file?: File) => {
    if (!file || !key || busy || error) return
    setBusy(true)
    try {
      const image = await compressEvidenceImage(file)
      if (item) await api.replace(item, image, 'Penggantian foto bukti transaksi', session)
      else await api.upload(row.project_id ?? '', key, image, session)
      await load()
      notify('Foto bukti tersimpan.', 'success')
    } catch (reason) {
      notify(reason instanceof Error ? reason.message : 'Bukti gagal disimpan.', 'error')
    }
    finally { setBusy(false) }
  }
  const remove = async () => {
    if (!item || busy) return
    setBusy(true)
    try {
      await api.remove(item, 'Penghapusan foto bukti transaksi', session)
      await load()
      notify('Foto bukti dihapus.', 'success')
    } finally { setBusy(false) }
  }
  return <><fieldset disabled={busy} className="transaction-evidence-editor" aria-busy={busy}><legend>Foto bukti transaksi</legend>
    {busy ? <p role="status">Menyiapkan foto…</p> : error ? <><p role="alert">{error}</p><button type="button" onClick={() => setReloadKey((value) => value + 1)}>Coba lagi</button></> : <>
      {item ? <><span className="transaction-evidence-attached">Foto terlampir</span><button type="button" onClick={() => setConfirmingRemoval(true)} aria-label="Hapus foto bukti">Hapus foto</button></> : <p>Belum ada foto.</p>}
      <label>{item ? 'Ganti foto' : 'Pilih foto'}<input aria-label={item ? 'Ganti foto bukti' : 'Pilih foto bukti'} hidden type="file" accept="image/jpeg,image/png,image/webp" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; void change(file) }} /></label>
    </>}
  </fieldset>
    {confirmingRemoval && <DeleteConfirmationDialog confirmation={{ title: 'Hapus foto bukti?', description: 'Foto bukti transaksi ini akan dihapus. Transaksinya tetap tersimpan.', confirmLabel: 'Hapus foto', onConfirm: remove }} onClose={() => setConfirmingRemoval(false)} />}
  </>
}
