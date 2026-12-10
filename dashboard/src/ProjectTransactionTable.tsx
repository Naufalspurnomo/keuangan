import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowDownUp, Check, Paperclip } from 'lucide-react'
import { TransactionRows } from './FinancePages'
import type { FinanceProject, FinanceTransaction } from './financeWorkspace'
import type { ProjectDocumentSession } from './projectDocumentApi'
import type { ProjectEvidenceApi, ProjectTransactionEvidence } from './projectEvidenceApi'
import { useNotification } from './Notifications'
import { useModalDialog } from './CanonicalDebtForms'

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
  const [reviewTarget, setReviewTarget] = useState<{ item: ProjectTransactionEvidence; status: 'approved' | 'rejected' } | null>(null)
  const [reviewReason, setReviewReason] = useState('')
  const [reviewError, setReviewError] = useState('')
  const [sortOrder, setSortOrder] = useState<'newest' | 'oldest'>('newest')
  const [sortOpen, setSortOpen] = useState(false)
  const sortButton = useRef<HTMLButtonElement>(null)
  const reviewDialog = useModalDialog(() => setReviewTarget(null), Boolean(reviewTarget), !busy)
  const notify = useNotification()
  const reload = useCallback(async () => {
    try { setEvidence(await evidenceApi.list(project.id)); setEvidenceReady(true); return true }
    catch { setEvidenceReady(false); setError('Daftar bukti belum dapat dimuat. Coba lagi sebelum menambahkan bukti.'); return false }
  }, [evidenceApi, project.id])
  useEffect(() => { void reload() }, [reload])

  async function upload(row: FinanceTransaction, file?: File) {
    const sourceKey = evidenceKey(row)
    if (!file || !sourceKey || !canWriteEvidence) return
    setBusy(row.id); setError('')
    try { await evidenceApi.upload(project.id, sourceKey, file, session); const refreshed = await reload(); if (refreshed) notify('Bukti berhasil ditambahkan.', 'success'); else setError('Bukti sudah disimpan, tetapi daftar belum dapat dimuat. Coba lagi untuk melihatnya.') }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Bukti belum dapat ditambahkan.') }
    finally { setBusy('') }
  }
  async function open(item: ProjectTransactionEvidence) {
    setBusy(item.id); setError('')
    try { const blob = await evidenceApi.download(item.id); const url = URL.createObjectURL(blob); window.open(url, '_blank', 'noopener,noreferrer'); window.setTimeout(() => URL.revokeObjectURL(url), 60_000) }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Bukti belum dapat dibuka.') }
    finally { setBusy('') }
  }
  async function review() {
    if (!reviewTarget || busy) return
    const { item, status } = reviewTarget
    const note = status === 'rejected' ? reviewReason.trim() : ''
    if (status === 'rejected' && !note) { setReviewError('Alasan penolakan wajib diisi.'); return }
    setReviewError('')
    setBusy(item.id); setError('')
    try { await evidenceApi.review(item, status, note, session); const refreshed = await reload(); setReviewTarget(null); if (refreshed) notify(status === 'approved' ? 'Bukti disetujui.' : 'Bukti ditolak.', 'success'); else setError('Peninjauan sudah disimpan, tetapi daftar bukti belum dapat dimuat. Coba lagi untuk melihatnya.') }
    catch (reason) { setReviewError(reason instanceof Error ? reason.message : 'Bukti belum dapat ditinjau.') }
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
      const items = sourceKey ? evidence.filter((entry) => entry.ledger_source_key === sourceKey) : []
      return <div className="transaction-evidence-cell">
        {!evidenceReady || !sourceKey ? <small>Bukti belum tersedia</small> : <>
          {items.map((item) => <div key={item.id}><button type="button" className="transaction-evidence-link" aria-label={items.length > 1 ? `Lihat bukti ${item.original_name}` : undefined} disabled={busy === item.id} onClick={() => void open(item)}><Paperclip size={14} /> {items.length > 1 ? item.original_name : 'Lihat bukti'}</button><small>{item.review_status === 'pending' ? 'Menunggu review' : item.review_status === 'approved' ? 'Disetujui' : 'Ditolak'}</small>{canWriteEvidence && item.review_status === 'pending' && <details><summary>Review bukti</summary><button type="button" disabled={busy === item.id} onClick={() => { setReviewReason(''); setReviewError(''); setReviewTarget({ item, status: 'approved' }) }}>Setujui</button><button type="button" disabled={busy === item.id} onClick={() => { setReviewReason(''); setReviewError(''); setReviewTarget({ item, status: 'rejected' }) }}>Tolak</button></details>}</div>)}
          {canWriteEvidence ? <label className="transaction-evidence-upload"><Paperclip size={14} /> {busy === row.id ? 'Menyimpan…' : 'Tambah bukti'}<input type="file" aria-label={`Tambah bukti ${row.notes || row.id}`} accept="image/jpeg,image/png,image/webp" disabled={busy === row.id} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; void upload(row, file) }} /></label> : !items.length && <small>—</small>}
        </>}
      </div>
    }} />
    {reviewTarget && <div className="modal-backdrop" role="presentation"><section ref={reviewDialog.dialogRef} onKeyDown={reviewDialog.onKeyDown} className="modal-card document-void-dialog" role="dialog" aria-modal="true" aria-label={reviewTarget.status === 'approved' ? 'Setujui bukti' : 'Tolak bukti'} tabIndex={-1}>
      <header><h2>{reviewTarget.status === 'approved' ? 'Setujui bukti?' : 'Tolak bukti?'}</h2></header>
      {reviewTarget.status === 'rejected' && <label>Alasan penolakan *<textarea aria-label="Alasan penolakan" value={reviewReason} onChange={(event) => setReviewReason(event.target.value)} autoFocus /></label>}
      {reviewError && <p role="alert" className="form-error">{reviewError}</p>}
      <div className="modal-actions"><button type="button" className="secondary-button" disabled={Boolean(busy)} onClick={() => setReviewTarget(null)}>Batal</button><button type="button" className={reviewTarget.status === 'rejected' ? 'primary-button danger' : 'primary-button'} disabled={Boolean(busy)} onClick={() => void review()}>{busy ? 'Menyimpan…' : reviewTarget.status === 'approved' ? 'Setujui bukti' : 'Tolak bukti'}</button></div>
    </section></div>}
  </>
}
