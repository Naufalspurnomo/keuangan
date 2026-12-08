import { useState, type FormEvent } from 'react'
import { Modal } from './FinanceForms'
import type { FinanceDebt } from './financeWorkspace'
import { IDR } from './financeView'
import RupiahAmountInput from './RupiahAmountInput'
import { jakartaToday } from './transactionApi'

export interface DebtMutationDraft { reason: string; occurredOn: string; amount?: number }

export function latestDebtEvent(debt: FinanceDebt) {
  const events = debt.events ?? []
  const claimed = new Set(events.flatMap((event) => [event.corrects_event_id, event.reverses_event_id].filter(Boolean)))
  return [...events].reverse().find((event) => event.event_type !== 'reversal' && !claimed.has(event.id))
}

export default function CanonicalDebtMutationDialog({ debt, action, saving, onSubmit, onClose }: {
  debt: FinanceDebt
  action: 'correction' | 'reversal'
  saving: boolean
  onSubmit: (draft: DebtMutationDraft) => Promise<void>
  onClose: () => void
}) {
  const target = latestDebtEvent(debt)
  const [amount, setAmount] = useState<number | null>(target?.amount ?? null)
  const [reason, setReason] = useState('')
  const [occurredOn, setOccurredOn] = useState(jakartaToday())
  const [error, setError] = useState('')
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (saving) return
    if (!target) { setError('Kejadian hutang tidak tersedia. Muat ulang data.'); return }
    const cleanReason = reason.trim().replace(/\s+/g, ' ')
    if (!cleanReason) { setError('Alasan wajib diisi.'); return }
    if (!occurredOn) { setError('Tanggal wajib diisi.'); return }
    if (action === 'correction' && (!Number.isSafeInteger(amount) || Number(amount) <= 0)) { setError('Jumlah harus lebih dari nol.'); return }
    try {
      setError('')
      await onSubmit({ reason: cleanReason, occurredOn, ...(action === 'correction' ? { amount: Number(amount) } : {}) })
    } catch (problem) { setError(problem instanceof Error ? problem.message : 'Perubahan belum dapat dipastikan.') }
  }
  const kind = target?.event_type === 'repayment' || target?.corrected_event_type === 'repayment' ? 'Pembayaran hutang' : 'Pencairan hutang'
  return <Modal title={action === 'correction' ? 'Koreksi hutang' : 'Balik kejadian hutang'} copy={`${debt.notes} · ${kind}${target ? ` · ${IDR.format(target.amount)}` : ''}`} onClose={onClose} busy={saving}>
    <form className="finance-form" onSubmit={submit} aria-busy={saving}>
      <div className="form-grid">
        {action === 'correction' && <RupiahAmountInput label="Jumlah pengganti" value={amount} onChange={setAmount} disabled={saving} />}
        <label><span>Tanggal *</span><input type="date" required value={occurredOn} disabled={saving} onChange={(event) => setOccurredOn(event.target.value)} /></label>
      </div>
      <label className="mutation-reason"><span>Alasan {action === 'correction' ? 'koreksi' : 'pembalikan'} *</span><textarea required maxLength={300} rows={3} value={reason} disabled={saving} onChange={(event) => setReason(event.target.value)} /></label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <footer><button type="button" className="secondary-button" onClick={onClose} disabled={saving}>Batal</button><button type="submit" className={action === 'correction' ? 'primary-button' : 'primary-button danger'} disabled={saving}>{saving ? 'Menyimpan…' : action === 'correction' ? 'Simpan koreksi' : 'Balik kejadian'}</button></footer>
    </form>
  </Modal>
}
