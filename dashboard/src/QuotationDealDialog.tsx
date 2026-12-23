import { Minus, Plus, X } from 'lucide-react'
import { useState } from 'react'

import { useModalDialog } from './CanonicalDebtForms'
import ModalLayer from './ModalLayer'
import { calculateInstallmentSchedule, installmentLabel, MAX_INSTALLMENTS } from './commercialFlow'
import { commercialPolicy } from './commercialDocumentPolicy'
import type { ProjectQuotation } from './projectDocuments'

const IDR = new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 })

export default function QuotationDealDialog({ item, busy, error, onClose, onConfirm }: {
  item: ProjectQuotation
  busy: boolean
  error: string
  onClose: () => void
  onConfirm: (dpPercent: number, installments: number) => void
}) {
  const dialog = useModalDialog(onClose, true, !busy)
  const [count, setCount] = useState(1)
  const percent = item.deposit_percent || commercialPolicy(item.template_key || 'hollawall').default_deposit_percent
  const schedule = calculateInstallmentSchedule(item.amount, percent, count)
  return <ModalLayer><section ref={dialog.dialogRef} onKeyDown={dialog.onKeyDown} className="modal-card qi-dialog" role="dialog" aria-modal="true" aria-label="Deal" tabIndex={-1}>
    <header><div><h2>Deal {IDR.format(item.amount)}</h2></div><button type="button" className="icon-button" aria-label="Tutup" disabled={busy} onClick={onClose}><X size={19} /></button></header>
    <div className="qi-dialog-body">
      <div className="qi-stepper"><span>Pembayaran setelah DP</span><div><button type="button" className="qi-icon" aria-label="Kurangi" disabled={busy || count <= 1} onClick={() => setCount(count - 1)}><Minus size={16} /></button><output aria-label="Jumlah pembayaran setelah DP">{count}×</output><button type="button" className="qi-icon" aria-label="Tambah" disabled={busy || count >= MAX_INSTALLMENTS} onClick={() => setCount(count + 1)}><Plus size={16} /></button></div></div>
      <ol className="qi-schedule">{schedule.map((entry) => <li key={entry.sequence}><span>{installmentLabel(entry, schedule)}</span><strong>{IDR.format(entry.amount)}</strong></li>)}</ol>
      {error && <p role="alert" className="form-error">{error}</p>}
    </div>
    <footer className="modal-actions"><button type="button" className="secondary-button" disabled={busy} onClick={onClose}>Batal</button><button type="button" className="primary-button" disabled={busy} onClick={() => onConfirm(percent, count)}>{busy ? 'Memproses…' : 'Deal'}</button></footer>
  </section></ModalLayer>
}
