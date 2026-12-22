import { useEffect, useState } from 'react'
import type { FinanceTransaction } from './financeWorkspace'
import { compressEvidenceImage } from './evidenceImage'
import { projectTransactionEvidenceKey, type ProjectEvidenceApi, type ProjectTransactionEvidence } from './projectEvidenceApi'
import type { ProjectDocumentSession } from './projectDocumentApi'

export default function TransactionEvidenceEditor({ row, api, session }: { row: FinanceTransaction; api: ProjectEvidenceApi; session: ProjectDocumentSession }) {
  const [item, setItem] = useState<ProjectTransactionEvidence | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const key = projectTransactionEvidenceKey(row)
  const load = async () => {
    const items = await api.list(row.project_id ?? '')
    setItem(items.find(value => value.ledger_source_key === key) ?? null)
  }
  useEffect(() => {
    let active = true
    api.list(row.project_id ?? '').then(items => { if (active) setItem(items.find(value => value.ledger_source_key === key) ?? null) }).catch(reason => { if (active) setError(reason instanceof Error ? reason.message : 'Bukti gagal dimuat.') }).finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [api, row.project_id, key])
  const change = async (file?: File) => {
    if (!file || !key || busy || error) return
    setBusy(true)
    try {
      const image = await compressEvidenceImage(file)
      if (item) await api.replace(item, image, 'Penggantian foto bukti transaksi', session)
      else await api.upload(row.project_id ?? '', key, image, session)
      await load()
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Bukti gagal disimpan.') }
    finally { setBusy(false) }
  }
  const remove = async () => {
    if (!item || busy || !window.confirm('Hapus foto bukti transaksi ini?')) return
    setBusy(true)
    try { await api.remove(item, 'Penghapusan foto bukti transaksi', session); await load() }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Bukti gagal dihapus.') }
    finally { setBusy(false) }
  }
  return <fieldset disabled={busy} className="transaction-evidence-editor"><legend>Foto bukti transaksi</legend>
    <p>Perubahan foto langsung disimpan, terpisah dari koreksi nominal.</p>
    {busy ? <p role="status">Memuat atau menyimpan bukti…</p> : error ? <p role="alert">{error}</p> : <>
      {item ? <><span>{item.original_name}</span><button type="button" onClick={() => void remove()} aria-label="Hapus foto bukti">Hapus foto</button></> : <p>Belum ada foto.</p>}
      <label>{item ? 'Ganti foto' : 'Pilih foto'}<input aria-label={item ? 'Ganti foto bukti' : 'Pilih foto bukti'} type="file" accept="image/jpeg,image/png,image/webp" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; void change(file) }} /></label>
    </>}
  </fieldset>
}
