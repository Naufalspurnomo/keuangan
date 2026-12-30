import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowDownUp, Check, Paperclip } from 'lucide-react'
import { TransactionRows } from './FinancePages'
import type { FinanceProject, FinanceTransaction } from './financeWorkspace'
import { useNotification } from './Notifications'
import type { ProjectDocumentSession } from './projectDocumentApi'
import { projectTransactionEvidenceKey, type ProjectEvidenceApi, type ProjectTransactionEvidence } from './projectEvidenceApi'
import { compressEvidenceImage } from './evidenceImage'

export default function ProjectTransactionTable({ project, rows, projects, evidenceApi, session, onEdit, onDelete, onCorrect, onReverse, lifecycleBusyId, canWriteEvidence }: {
  project: FinanceProject; rows: FinanceTransaction[]; projects: FinanceProject[]; evidenceApi: ProjectEvidenceApi
  session: ProjectDocumentSession; onEdit?: (row: FinanceTransaction) => void; onDelete?: (row: FinanceTransaction) => void
  onCorrect?: (row: FinanceTransaction) => void; onReverse?: (row: FinanceTransaction) => void
  lifecycleBusyId?: string | null; canWriteEvidence?: boolean
}) {
  const [evidence, setEvidence] = useState<ProjectTransactionEvidence[]>([])
  const [evidenceReady, setEvidenceReady] = useState(false)
  const [error, setError] = useState('')
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const notify = useNotification()
  const [sortOrder, setSortOrder] = useState<'newest' | 'oldest'>('newest')
  const [sortOpen, setSortOpen] = useState(false)
  const sortButton = useRef<HTMLButtonElement>(null)
  const reload = useCallback(async () => {
    try {
      setEvidence(await evidenceApi.list(project.id))
      setEvidenceReady(true)
      setError('')
    } catch {
      setEvidenceReady(false)
      setError('Foto bukti belum bisa dimuat. Coba lagi.')
    }
  }, [evidenceApi, project.id])
  useEffect(() => { void reload() }, [reload])
  async function open(item: ProjectTransactionEvidence) {
    try {
      const blob = await evidenceApi.download(item.id)
      const url = URL.createObjectURL(blob)
      window.open(url, '_blank', 'noopener,noreferrer')
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (reason) {
      notify(reason instanceof Error ? reason.message : 'Bukti belum bisa dibuka.', 'error')
    }
  }
  async function savePhoto(row: FinanceTransaction, file?: File) {
    const sourceKey = projectTransactionEvidenceKey(row)
    if (!file || !sourceKey || !canWriteEvidence || busyKey) return
    setBusyKey(sourceKey)
    try {
      const image = await compressEvidenceImage(file)
      const existing = evidence.find((entry) => entry.ledger_source_key === sourceKey)
      if (existing) await evidenceApi.replace(existing, image, 'Ganti foto bukti transaksi', session)
      else await evidenceApi.upload(project.id, sourceKey, image, session)
      await reload()
      notify('Foto bukti tersimpan.', 'success')
    } catch (reason) {
      notify(reason instanceof Error ? reason.message : 'Bukti gagal disimpan.', 'error')
    } finally { setBusyKey(null) }
  }
  const sortedRows = [...rows].sort((left, right) => (sortOrder === 'newest' ? -1 : 1) * (left.date.localeCompare(right.date) || left.created_at.localeCompare(right.created_at)))
  return <>
    <header className="project-transaction-heading"><h2>Daftar transaksi</h2><div className="project-transaction-sort" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setSortOpen(false) }} onKeyDown={(event) => { if (event.key === 'Escape' && sortOpen) { event.preventDefault(); setSortOpen(false); sortButton.current?.focus() } }}>
      <button ref={sortButton} type="button" className="icon-button project-transaction-sort-button" aria-label="Urutkan transaksi" aria-description={sortOrder === 'newest' ? 'Saat ini terbaru' : 'Saat ini terlama'} aria-expanded={sortOpen} aria-controls={sortOpen ? 'project-transaction-sort-options' : undefined} title={sortOrder === 'newest' ? 'Terbaru' : 'Terlama'} onClick={() => setSortOpen((open) => !open)}><ArrowDownUp size={18} aria-hidden="true" /></button>
      {sortOpen && <div id="project-transaction-sort-options" className="project-transaction-sort-options" role="group" aria-label="Urutan transaksi">{([['newest', 'Terbaru'], ['oldest', 'Terlama']] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={sortOrder === value} onClick={() => { setSortOrder(value); setSortOpen(false); sortButton.current?.focus() }}><span>{label}</span>{sortOrder === value && <Check size={16} aria-hidden="true" />}</button>)}</div>}
    </div></header>
    {error && <p className="form-error" role="alert">{error} <button type="button" onClick={() => { setError(''); void reload() }}>Coba lagi</button></p>}
    <TransactionRows projectContext showWallet={false} rows={sortedRows} projects={projects} onEdit={onEdit} onDelete={onDelete} onCorrect={onCorrect} onReverse={onReverse} lifecycleBusyId={lifecycleBusyId} renderEvidence={(row) => {
      const sourceKey = projectTransactionEvidenceKey(row)
      const item = sourceKey ? evidence.find((entry) => entry.ledger_source_key === sourceKey) : undefined
      const canEdit = Boolean(canWriteEvidence && sourceKey && evidenceReady)
      return <div className="transaction-evidence-cell">
        {!evidenceReady ? <small role="status">Memuat bukti…</small> : item ? <>
          <button type="button" className="transaction-evidence-link" aria-label="Lihat foto bukti transaksi" onClick={() => void open(item)}><Paperclip size={14} /> Lihat foto</button>
          {canEdit && <label className="transaction-evidence-upload"><Paperclip size={14} /> Ganti foto<input aria-label="Ganti foto bukti transaksi" hidden type="file" accept="image/jpeg,image/png,image/webp" disabled={busyKey === sourceKey} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; void savePhoto(row, file) }} /></label>}
        </> : <>
          <small>Belum ada foto</small>
          {canEdit && <label className="transaction-evidence-upload"><Paperclip size={14} /> Tambah foto<input aria-label="Tambah foto bukti transaksi" hidden type="file" accept="image/jpeg,image/png,image/webp" disabled={busyKey === sourceKey} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; void savePhoto(row, file) }} /></label>}
        </>}
      </div>
    }} />
  </>
}
