import { useState, type FormEvent } from 'react'

import { Modal } from './FinanceForms'
import type { FinanceTransaction } from './financeWorkspace'
import RupiahAmountInput from './RupiahAmountInput'
import { OFFICE_WRITE_CATEGORIES, PROJECT_CURRENT_INCOME_CATEGORIES, PROJECT_LOCAL_EXPENSE_CATEGORIES } from './transactionMappings'

export interface TransactionMutationDraft {
  reason: string
  amount?: number
  adminFee?: number
  occurredAt?: string
  description?: string
  category?: string
  purchasedBy?: string | null
}

export default function CanonicalTransactionMutationDialog({ row, action, saving, onSubmit, onClose }: {
  row: FinanceTransaction
  action: 'correction' | 'reversal'

  saving: boolean
  onSubmit: (draft: TransactionMutationDraft) => Promise<void>
  onClose: () => void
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

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (saving) return
    const cleanReason = reason.trim()
    if (!cleanReason) { setError('Alasan wajib diisi.'); return }
    if (action === 'reversal') {
      try { setError(''); await onSubmit({ reason: cleanReason }) }
      catch (problem) { setError(problem instanceof Error ? problem.message : 'Pembalikan belum dapat dipastikan.') }
      return
    }
    if (amount === null || !description.trim() || !category) { setError('Nominal, keterangan, dan kategori wajib diisi.'); return }

    if (category === 'Tendon' && !/^[1-9]\d{0,2}$/.test(tendonSequence)) { setError('Isi nomor Tendon antara 1 dan 999.'); return }
    const resolvedCategory = category === 'Tendon' ? `Tendon ${tendonSequence}` : category
    const materialExpense = row.scope === 'project' && row.direction === 'expense' && resolvedCategory === 'Bahan'
    const buyerChanged = materialExpense && purchasedBy.trim() !== (row.purchased_by ?? '')
    if (amount === row.amount && adminFee === (row.admin_fee ?? 0) && date === row.date && description.trim() === row.notes && resolvedCategory === initialCategory && !buyerChanged) {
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
    title={action === 'correction' ? 'Koreksi transaksi' : 'Balik transaksi'}
      copy={action === 'correction' ? `Lingkup ${row.scope === 'project' ? 'Project' : 'Operasional kantor'} · ${row.notes}` : `Efek kas transaksi ${row.notes} akan dinetralkan. Riwayat tetap tersimpan.`}
    onClose={onClose}
  >
    <form className="finance-form" onSubmit={submit} aria-busy={saving}>
      {action === 'correction' && <fieldset disabled={saving} className="transaction-correction-fields"><div className="form-grid">
        <label><span>Tanggal transaksi *</span><input type="date" required value={date} onChange={(event) => setDate(event.target.value)} /></label>
        <RupiahAmountInput label="Jumlah" value={amount} onChange={setAmount} disabled={saving} />
        <RupiahAmountInput label="Biaya Admin" required={false} value={adminFee} onChange={setAdminFee} disabled={saving} />
        <label><span>Kategori *</span><select required value={category} onChange={(event) => setCategory(event.target.value)}>{categoryOptions.map((item) => <option value={item} key={item}>{item}</option>)}</select></label>
        {row.scope === 'project' && row.direction === 'income' && category === 'Tendon' && <label><span>Tendon ke- *</span><input type="number" min="1" max="999" step="1" required value={tendonSequence} onChange={(event) => setTendonSequence(event.target.value)} /></label>}
        {row.scope === 'project' && row.direction === 'expense' && category === 'Bahan' && <label><span>Dibeli oleh</span><input maxLength={100} value={purchasedBy} onChange={(event) => setPurchasedBy(event.target.value)} /></label>}
        <label className="wide"><span>Keterangan *</span><textarea required maxLength={200} rows={3} value={description} onChange={(event) => setDescription(event.target.value)} /></label>
      </div></fieldset>}
      {action === 'reversal' && <p className="form-guidance">Pembalikan membuat event penyeimbang dan mempertahankan catatan transaksi asli.</p>}
      <label className="mutation-reason"><span>Alasan {action === 'correction' ? 'koreksi' : 'pembalikan'} *</span><textarea required maxLength={300} rows={3} value={reason} disabled={saving} onChange={(event) => setReason(event.target.value)} /></label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <footer><button type="button" className="secondary-button" onClick={onClose} disabled={saving}>Batal</button><button type="submit" className={action === 'correction' ? 'primary-button' : 'primary-button danger'} disabled={saving}>{saving ? 'Menyimpan perubahan…' : action === 'correction' ? 'Simpan koreksi' : 'Konfirmasi pembalikan'}</button></footer>
    </form>
  </Modal>
}
