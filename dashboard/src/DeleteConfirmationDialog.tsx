import { Trash2 } from 'lucide-react'
import { useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useModalDialog } from './CanonicalDebtForms'

export interface DeleteConfirmation {
  title: string
  description: string
  details?: Array<{ label: string; value: string }>
  consequence?: string
  confirmationWord?: string
  disabled?: boolean
  confirmLabel: string
  busyLabel?: string
  icon?: ReactNode
  onConfirm: () => void | Promise<void>
}

export default function DeleteConfirmationDialog({ confirmation, onClose }: { confirmation: DeleteConfirmation; onClose: () => void }) {
  const titleId = useId()
  const descriptionId = useId()
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submitting = useRef(false)
  const dialog = useModalDialog(onClose, true, !busy)
  const canConfirm = !confirmation.disabled && (!confirmation.confirmationWord || value === confirmation.confirmationWord)

  const confirm = async () => {
    if (!canConfirm || submitting.current) return
    submitting.current = true
    setBusy(true)
    setError('')
    try { await confirmation.onConfirm(); onClose() }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Penghapusan belum dapat diselesaikan.') }
    finally { submitting.current = false; setBusy(false) }
  }

  // Portal: dialog tetap dapat dipakai saat dibuka dari dalam form atau fieldset yang sedang dikunci.
  return createPortal(<div className="delete-dialog-backdrop">
    <section ref={dialog.dialogRef} className="delete-dialog" role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={descriptionId} onKeyDown={dialog.onKeyDown} tabIndex={-1}>
      <div className="delete-dialog-heading"><span className="delete-dialog-icon">{confirmation.icon ?? <Trash2 size={21} aria-hidden="true" />}</span><h2 id={titleId}>{confirmation.title}</h2></div>
      <p id={descriptionId} className="delete-dialog-description">{confirmation.description}</p>
      {confirmation.details && confirmation.details.length > 0 && <dl className="delete-dialog-details">{confirmation.details.map((item) => <div key={item.label}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}</dl>}
      {confirmation.consequence && <p className="delete-dialog-consequence">{confirmation.consequence}</p>}
      {confirmation.confirmationWord && <label className="delete-dialog-confirmation"><span>Ketik <strong>{confirmation.confirmationWord}</strong> untuk melanjutkan</span><input value={value} onChange={(event) => setValue(event.target.value)} autoComplete="off" spellCheck={false} disabled={busy} /></label>}
      {error && <p className="delete-dialog-error" role="alert">{error}</p>}
      <div className="delete-dialog-actions"><button type="button" className="secondary-button" onClick={onClose} disabled={busy} autoFocus>Batal</button><button type="button" className="danger-button" onClick={() => void confirm()} disabled={!canConfirm || busy}>{busy ? confirmation.busyLabel ?? 'Menghapus…' : confirmation.confirmLabel}</button></div>
    </section>
  </div>, document.body)
}
