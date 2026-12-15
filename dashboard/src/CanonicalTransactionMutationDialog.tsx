import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Eye, Paperclip, Trash2, Upload } from 'lucide-react'

import { Modal } from './FinanceForms'
import type { FinanceTransaction } from './financeWorkspace'
import RupiahAmountInput from './RupiahAmountInput'
import { OFFICE_WRITE_CATEGORIES, PROJECT_CURRENT_INCOME_CATEGORIES, PROJECT_LOCAL_EXPENSE_CATEGORIES } from './transactionMappings'
import type { ProjectDocumentSession } from './projectDocumentApi'
import { projectTransactionEvidenceKey, type ProjectEvidenceApi, type ProjectTransactionEvidence } from './projectEvidenceApi'

export interface TransactionMutationDraft {
  reason: string
  amount?: number
  adminFee?: number
  occurredAt?: string
  description?: string
  category?: string
  purchasedBy?: string | null
}

export default function CanonicalTransactionMutationDialog({ row, action, saving, onSubmit, onClose, evidenceApi, evidenceSession }: {
  row: FinanceTransaction
  action: 'correction' | 'reversal'
  saving: boolean
  onSubmit: (draft: TransactionMutationDraft) => Promise<void>
  onClose: () => void
  evidenceApi?: ProjectEvidenceApi
  evidenceSession?: ProjectDocumentSession
}) {
  const initialCategory = row.category ?? row.office_category ?? ''
  const initialTendon = initialCategory.match(/^Tendon\s+([1-9]\d{0,2})$/i)?.[1] ?? ''
  const initialSelection = initialTendon ? 'Tendon' : initialCategory
  const categoryOptions: string[] = row.scope === 'office'
    ? [...OFFICE_WRITE_CATEGORIES]
    : row.direction === 'income' ? [...PROJECT_CURRENT_INCOME_CATEGORIES] : [...PROJECT_LOCAL_EXPENSE_CATEGORIES]
  if (initialSelection && !categoryOptions.includes(initialSelection)) categoryOptions.unshift(initialSelection)
  const [amount, setAmount] = useState<number | null>(row.amount)
  const [adminFee, setAdminFee] = useState<number | null>(row.admin_fee ?? 0)
  const [date, setDate] = useState(row.date)
  const [description, setDescription] = useState(row.notes)
  const [category, setCategory] = useState(initialSelection || categoryOptions[0] || '')
  const [tendonSequence, setTendonSequence] = useState(initialTendon)
  const [purchasedBy, setPurchasedBy] = useState(row.purchased_by ?? '')
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [evidence, setEvidence] = useState<ProjectTransactionEvidence | null>(null)
  const [evidenceReady, setEvidenceReady] = useState(false)
  const [evidenceBusy, setEvidenceBusy] = useState('')
  const [evidenceError, setEvidenceError] = useState('')
  const [evidenceNotice, setEvidenceNotice] = useState('')
  const [evidenceChanged, setEvidenceChanged] = useState(false)
  const [removeArmed, setRemoveArmed] = useState(false)
  const evidenceProjectId = row.project_id ?? ''
  const evidenceSourceKey = projectTransactionEvidenceKey(row)
  const evidenceEnabled = action === 'correction'
    && row.scope === 'project'
    && Boolean(evidenceApi && evidenceSession && evidenceProjectId && evidenceSourceKey)
  const busy = saving || Boolean(evidenceBusy)

  const reloadEvidence = useCallback(async () => {
    if (!evidenceApi || !evidenceProjectId || !evidenceSourceKey) return
    setEvidenceReady(false)
    setEvidenceError('')
    try {
      const items = await evidenceApi.list(evidenceProjectId)
      setEvidence(items.find((item) => item.ledger_source_key === evidenceSourceKey) ?? null)
      setEvidenceReady(true)
    } catch (problem) {
      setEvidenceError(problem instanceof Error ? problem.message : 'Bukti transaksi belum dapat dimuat.')
    }
  }, [evidenceApi, evidenceProjectId, evidenceSourceKey])

  useEffect(() => {
    if (evidenceEnabled) void reloadEvidence()
  }, [evidenceEnabled, reloadEvidence])

  async function openEvidence() {
    if (!evidenceApi || !evidence) return
    setEvidenceBusy('open')
    setEvidenceError('')
    try {
      const blob = await evidenceApi.download(evidence.id)
      const url = URL.createObjectURL(blob)
      window.open(url, '_blank', 'noopener,noreferrer')
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (problem) {
      setEvidenceError(problem instanceof Error ? problem.message : 'Bukti belum dapat dibuka.')
    } finally {
      setEvidenceBusy('')
    }
  }

  async function saveEvidence(file?: File) {
    if (!file || !evidenceApi || !evidenceSession || !evidenceProjectId || !evidenceSourceKey) return
    const cleanReason = reason.trim()
    if (!cleanReason) {
      setEvidenceError('Isi alasan koreksi sebelum mengubah bukti.')
      return
    }
    setEvidenceBusy(evidence ? 'replace' : 'upload')
    setEvidenceError('')
    setEvidenceNotice('')
    try {
      const next = evidence
        ? await evidenceApi.replace(evidence, file, cleanReason, evidenceSession)
        : await evidenceApi.upload(evidenceProjectId, evidenceSourceKey, file, evidenceSession)
      setEvidence(next)
      setEvidenceChanged(true)
      setRemoveArmed(false)
      setEvidenceNotice(evidence ? 'Bukti diganti. Arsip bukti sebelumnya tetap tersimpan.' : 'Bukti ditambahkan ke transaksi.')
    } catch (problem) {
      setEvidenceError(problem instanceof Error ? problem.message : 'Bukti belum dapat disimpan.')
    } finally {
      setEvidenceBusy('')
    }
  }

  async function removeEvidence() {
    if (!evidence || !evidenceApi || !evidenceSession) return
    const cleanReason = reason.trim()
    if (!cleanReason) {
      setEvidenceError('Isi alasan koreksi sebelum menghapus bukti.')
      return
    }
    setEvidenceBusy('remove')
    setEvidenceError('')
    setEvidenceNotice('')
    try {
      await evidenceApi.remove(evidence, cleanReason, evidenceSession)
      setEvidence(null)
      setEvidenceChanged(true)
      setRemoveArmed(false)
      setEvidenceNotice('Bukti dihapus dari tampilan transaksi. Arsip audit tetap tersimpan.')
    } catch (problem) {
      setEvidenceError(problem instanceof Error ? problem.message : 'Bukti belum dapat dihapus.')
    } finally {
      setEvidenceBusy('')
    }
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    const cleanReason = reason.trim()
    if (!cleanReason) { setError('Keterangan wajib diisi.'); return }
    if (action === 'reversal') {
      try { setError(''); await onSubmit({ reason: cleanReason }) }
      catch (problem) { setError(problem instanceof Error ? problem.message : 'Penghapusan belum dapat dipastikan.') }
      return
    }
    if (amount === null || !description.trim() || !category) { setError('Nominal, keterangan, dan kategori wajib diisi.'); return }

    if (category === 'Tendon' && !/^[1-9]\d{0,2}$/.test(tendonSequence)) { setError('Isi nomor Tendon antara 1 dan 999.'); return }
    const resolvedCategory = category === 'Tendon' ? `Tendon ${tendonSequence}` : category
    const materialExpense = row.scope === 'project' && row.direction === 'expense' && resolvedCategory === 'Bahan'
    const buyerChanged = materialExpense && purchasedBy.trim() !== (row.purchased_by ?? '')
    const transactionChanged = amount !== row.amount || adminFee !== (row.admin_fee ?? 0) || date !== row.date
      || description.trim() !== row.notes || resolvedCategory !== initialCategory || buyerChanged
    if (!transactionChanged) {
      if (evidenceChanged) { onClose(); return }
      setError('Ubah setidaknya satu nilai sebelum menyimpan koreksi.')
      return
    }
    const occurredAt = date === row.date ? undefined : `${date}T00:00:00+07:00`
    try {
      setError('')
      await onSubmit({
        reason: cleanReason,
        ...(amount === row.amount ? {} : { amount }),
        ...(adminFee === (row.admin_fee ?? 0) ? {} : { adminFee: adminFee ?? 0 }),
        ...(occurredAt ? { date, occurredAt } : {}),
        ...(description.trim() === row.notes ? {} : { description: description.trim() }),
        ...(resolvedCategory === initialCategory ? {} : { category: resolvedCategory }),
        ...(buyerChanged ? { purchasedBy: purchasedBy.trim() || null } : {}),
      })
    } catch (problem) { setError(problem instanceof Error ? problem.message : 'Koreksi belum dapat dipastikan.') }
  }

  return <Modal
    title={action === 'correction' ? 'Koreksi transaksi' : 'Hapus transaksi'}
    copy={action === 'correction' ? `Lingkup ${row.scope === 'project' ? 'Project' : 'Operasional kantor'} · ${row.notes}` : `Transaksi ${row.notes}`}
    onClose={() => { if (!busy) onClose() }}
  >
    <form className="finance-form" onSubmit={submit} aria-busy={busy}>
      {action === 'correction' && <fieldset disabled={busy} className="transaction-correction-fields"><div className="form-grid">
        <label><span>Tanggal transaksi *</span><input type="date" required value={date} onChange={(event) => setDate(event.target.value)} /></label>
        <RupiahAmountInput label="Jumlah" value={amount} onChange={setAmount} disabled={busy} />
        <RupiahAmountInput label="Biaya Admin" required={false} value={adminFee} onChange={setAdminFee} disabled={busy} />
        <label><span>Kategori *</span><select required value={category} onChange={(event) => setCategory(event.target.value)}>{categoryOptions.map((item) => <option value={item} key={item}>{item}</option>)}</select></label>
        {row.scope === 'project' && row.direction === 'income' && category === 'Tendon' && <label><span>Tendon ke- *</span><input type="number" min="1" max="999" step="1" required value={tendonSequence} onChange={(event) => setTendonSequence(event.target.value)} /></label>}
        {row.scope === 'project' && row.direction === 'expense' && category === 'Bahan' && <label><span>Dibeli oleh</span><input maxLength={100} value={purchasedBy} onChange={(event) => setPurchasedBy(event.target.value)} /></label>}
        <label className="wide"><span>Keterangan *</span><textarea required maxLength={200} rows={3} value={description} onChange={(event) => setDescription(event.target.value)} /></label>
      </div></fieldset>}
      {evidenceEnabled && <fieldset className="transaction-evidence-editor" disabled={busy}>
        <legend>Bukti transaksi</legend>
        <p className="field-help">Satu transaksi memiliki satu bukti aktif. Penggantian dan penghapusan dicatat sebagai arsip audit.</p>
        {evidenceError && <p className="form-error" role="alert">{evidenceError}</p>}
        {evidenceNotice && <p className="form-success" role="status">{evidenceNotice}</p>}
        {!evidenceReady ? <p className="transaction-evidence-loading">Memuat bukti transaksi…</p> : evidence ? <>
          <div className="transaction-evidence-current"><button type="button" className="transaction-evidence-link" onClick={() => void openEvidence()}><Eye size={15} /> Buka bukti</button><span>{evidence.original_name}</span></div>
          <div className="transaction-evidence-edit-actions">
            <label className="secondary-button evidence-file-action"><Upload size={15} /> {evidenceBusy === 'replace' ? 'Mengganti…' : 'Ganti bukti'}<input type="file" accept="image/jpeg,image/png,image/webp" aria-label="Ganti bukti transaksi" disabled={busy} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; void saveEvidence(file) }} /></label>
            {!removeArmed ? <button type="button" className="danger-button" onClick={() => setRemoveArmed(true)}><Trash2 size={15} /> Hapus bukti</button> : <div className="transaction-evidence-remove-confirm"><span>Hapus bukti aktif dari transaksi?</span><button type="button" className="secondary-button" onClick={() => setRemoveArmed(false)}>Batal</button><button type="button" className="danger-button" onClick={() => void removeEvidence()}>{evidenceBusy === 'remove' ? 'Menghapus…' : 'Hapus bukti'}</button></div>}
          </div>
        </> : <label className="secondary-button evidence-file-action"><Paperclip size={15} /> Tambah bukti<input type="file" accept="image/jpeg,image/png,image/webp" aria-label="Tambah bukti transaksi" disabled={busy} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; void saveEvidence(file) }} /></label>}
      </fieldset>}
      <label className="mutation-reason"><span>{action === 'correction' ? 'Alasan koreksi' : 'Keterangan penghapusan'} *</span><textarea required maxLength={300} rows={3} value={reason} disabled={busy} onChange={(event) => setReason(event.target.value)} /></label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <footer><button type="button" className="secondary-button" onClick={onClose} disabled={busy}>Batal</button><button type="submit" className={action === 'correction' ? 'primary-button' : 'primary-button danger'} disabled={busy}>{saving ? action === 'correction' ? 'Menyimpan perubahan…' : 'Menghapus…' : action === 'correction' ? evidenceChanged ? 'Tutup koreksi' : 'Simpan koreksi' : 'Hapus transaksi'}</button></footer>
    </form>
  </Modal>
}
