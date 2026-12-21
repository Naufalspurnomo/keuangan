import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowDownUp, Check, Paperclip, RefreshCw, Trash2 } from 'lucide-react'
import { TransactionRows } from './FinancePages'
import type { FinanceProject, FinanceTransaction } from './financeWorkspace'
import type { ProjectDocumentSession } from './projectDocumentApi'
import type { ProjectEvidenceApi, ProjectTransactionEvidence } from './projectEvidenceApi'
import { useNotification } from './Notifications'
import { compressEvidenceImage } from './evidenceImage'

function evidenceKey(row: FinanceTransaction): string | null {
  if (row.canonical_transaction_root_id) return `canonical:${row.canonical_transaction_root_id.toLowerCase()}`
  return row.canonical_transaction_id ? null : row.id
}

export default function ProjectTransactionTable({ project, rows, projects, evidenceApi, session, onEdit, onDelete, onCorrect, onReverse, lifecycleBusyId, canWriteEvidence = true }: {
  project: FinanceProject; rows: FinanceTransaction[]; projects: FinanceProject[]; evidenceApi: ProjectEvidenceApi
  session: ProjectDocumentSession; onEdit?: (row: FinanceTransaction) => void; onDelete?: (row: FinanceTransaction) => void
  onCorrect?: (row: FinanceTransaction) => void; onReverse?: (row: FinanceTransaction) => void
  lifecycleBusyId?: string | null; canWriteEvidence?: boolean
}) {
  const [evidence, setEvidence] = useState<ProjectTransactionEvidence[]>([])
  const [evidenceReady, setEvidenceReady] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [sortOrder, setSortOrder] = useState<'newest' | 'oldest'>('newest')
  const [sortOpen, setSortOpen] = useState(false)
  const sortButton = useRef<HTMLButtonElement>(null)
  const notify = useNotification()
  const reload = useCallback(async () => {
    try { setEvidence(await evidenceApi.list(project.id)); setEvidenceReady(true); return true }
    catch { setEvidenceReady(false); setError('Daftar bukti belum dapat dimuat. Coba lagi.'); return false }
  }, [evidenceApi, project.id])
  useEffect(() => { void reload() }, [reload])

  async function upload(row: FinanceTransaction, file?: File) {
    const sourceKey = evidenceKey(row)
    if (!file || !sourceKey || !canWriteEvidence) return
    setBusy(row.id); setError('')
    try {
      const compressed = await compressEvidenceImage(file)
      await evidenceApi.upload(project.id, sourceKey, compressed, session)
      const refreshed = await reload()
      if (refreshed) notify('Bukti foto berhasil disimpan.', 'success')
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Bukti belum dapat disimpan.') }
    finally { setBusy('') }
  }
  async function replace(item: ProjectTransactionEvidence, file?: File) {
    if (!file || !canWriteEvidence) return
    setBusy(item.id); setError('')
    try {
      const compressed = await compressEvidenceImage(file)
      await evidenceApi.replace(item, compressed, 'Penggantian foto bukti transaksi', session)
      const refreshed = await reload()
      if (refreshed) notify('Bukti foto berhasil diganti.', 'success')
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Bukti belum dapat diganti.') }
    finally { setBusy('') }
  }
  async function remove(item: ProjectTransactionEvidence) {
    if (!canWriteEvidence || !window.confirm('Hapus foto bukti transaksi ini?')) return
    setBusy(item.id); setError('')
    try {
      await evidenceApi.remove(item, 'Penghapusan foto bukti transaksi oleh admin', session)
      const refreshed = await reload()
      if (refreshed) notify('Bukti foto dihapus.', 'success')
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Bukti belum dapat dihapus.') }
    finally { setBusy('') }
  }
  async function open(item: ProjectTransactionEvidence) {
    setBusy(item.id); setError('')
    try { const blob = await evidenceApi.download(item.id); const url = URL.createObjectURL(blob); window.open(url, '_blank', 'noopener,noreferrer'); window.setTimeout(() => URL.revokeObjectURL(url), 60_000) }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Bukti belum dapat dibuka.') }
    finally { setBusy('') }
  }
  const sortedRows = [...rows].sort((left, right) => {
    const direction = sortOrder === 'newest' ? -1 : 1
    return direction * (left.date.localeCompare(right.date) || left.created_at.localeCompare(right.created_at))
  })
  return <>
    <header className="project-transaction-heading"><h2>Aktivitas tercatat</h2><div className="project-transaction-sort" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setSortOpen(false) }} onKeyDown={(event) => { if (event.key === 'Escape' && sortOpen) { event.preventDefault(); setSortOpen(false); sortButton.current?.focus() } }}>
      <button ref={sortButton} type="button" className="icon-button project-transaction-sort-button" aria-label="Urutkan transaksi" aria-description={sortOrder === 'newest' ? 'Saat ini terbaru' : 'Saat ini terlama'} aria-expanded={sortOpen} aria-controls={sortOpen ? 'project-transaction-sort-options' : undefined} title={sortOrder === 'newest' ? 'Urutkan: terbaru' : 'Urutkan: terlama'} onClick={() => setSortOpen((open) => !open)}><ArrowDownUp size={18} aria-hidden="true" /></button>
      {sortOpen && <div id="project-transaction-sort-options" className="project-transaction-sort-options" role="group" aria-label="Urutan transaksi">{([['newest', 'Terbaru'], ['oldest', 'Terlama']] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={sortOrder === value} onClick={() => { setSortOrder(value); setSortOpen(false); sortButton.current?.focus() }}><span>{label}</span>{sortOrder === value && <Check size={16} aria-hidden="true" />}</button>)}</div>}
    </div></header>
    {error && <p className="form-error" role="alert">{error} <button type="button" onClick={() => { setError(''); void reload() }}>Coba lagi</button></p>}
    <TransactionRows projectContext showWallet={false} rows={sortedRows} projects={projects} onEdit={onEdit} onDelete={onDelete} onCorrect={onCorrect} onReverse={onReverse} lifecycleBusyId={lifecycleBusyId} renderEvidence={(row) => {
      const sourceKey = evidenceKey(row)
      const item = sourceKey ? evidence.find((entry) => entry.ledger_source_key === sourceKey) : undefined
      return <div className="transaction-evidence-cell">
        {!evidenceReady ? <small role="status">Memuat bukti…</small> : item ? <>
          <button type="button" className="transaction-evidence-link" aria-label="Lihat foto bukti transaksi" disabled={busy === item.id} onClick={() => void open(item)}><Paperclip size={14} /> Lihat foto</button>
          {canWriteEvidence && <div className="transaction-evidence-actions">
            <label className="transaction-evidence-link"><RefreshCw size={13} /> Ganti foto<input type="file" aria-label="Ganti foto bukti transaksi" accept="image/jpeg,image/png,image/webp" disabled={busy === item.id} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; void replace(item, file) }} /></label>
            <button type="button" className="transaction-evidence-link danger" disabled={busy === item.id} onClick={() => void remove(item)}><Trash2 size={13} /> Hapus foto</button>
          </div>}
        </> : canWriteEvidence ? <label className="transaction-evidence-upload"><Paperclip size={14} /> Tambah foto<input type="file" aria-label="Tambah foto bukti transaksi" accept="image/jpeg,image/png,image/webp" disabled={busy === row.id} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; void upload(row, file) }} /></label> : <small>Belum ada foto</small>}
      </div>
    }} />
  </>
}
