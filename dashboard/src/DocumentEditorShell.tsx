import { Trash2, X } from 'lucide-react'
import { useState, type ReactNode } from 'react'

import DeleteConfirmationDialog, { type DeleteConfirmation } from './DeleteConfirmationDialog'

const IDR = new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 })

interface DocumentEditorShellProps {
  title: string
  label: string
  total: number
  dirty: boolean
  busy: boolean
  error: string
  preview: ReactNode
  actions: ReactNode
  onClose: () => void
  onDiscard?: () => void
  onSubmit: (issue: boolean) => void
  children: ReactNode
}

/** Form beside the live sheet, with the total and the actions always in reach. */
export default function DocumentEditorShell({ title, label, total, dirty, busy, error, preview, actions, onClose, onDiscard, onSubmit, children }: DocumentEditorShellProps) {
  const [view, setView] = useState<'edit' | 'preview'>('edit')
  const [confirmation, setConfirmation] = useState<DeleteConfirmation | null>(null)
  const close = () => {
    if (!dirty) { onClose(); return }
    setConfirmation({ title: 'Buang perubahan?', description: 'Isian yang belum disimpan akan hilang.', confirmLabel: 'Buang', onConfirm: onClose })
  }
  return <form className="qi-editor" aria-label={label} aria-busy={busy} noValidate onSubmit={(event) => {
    event.preventDefault()
    if (!busy) onSubmit((event.nativeEvent as SubmitEvent).submitter?.getAttribute('data-action') === 'issue')
  }}>
    <header className="qi-editor-head">
      <h2>{title}</h2>
      <div className="qi-segment qi-view-switch" role="tablist" aria-label="Tampilan">
        <button type="button" role="tab" aria-selected={view === 'edit'} onClick={() => setView('edit')}>Isi</button>
        <button type="button" role="tab" aria-selected={view === 'preview'} onClick={() => setView('preview')}>Pratinjau</button>
      </div>
      {onDiscard && <button type="button" className="qi-icon is-danger" aria-label="Hapus draf" title="Hapus draf" disabled={busy} onClick={onDiscard}><Trash2 size={18} /></button>}
      <button type="button" className="qi-icon" aria-label="Tutup" title="Tutup" disabled={busy} onClick={close}><X size={20} /></button>
    </header>
    <div className={`qi-editor-layout is-${view}`}>
      <div className="qi-editor-form">{children}</div>
      <aside className="qi-editor-preview" aria-label="Pratinjau">{preview}</aside>
    </div>
    <footer className="qi-editor-bar">
      {error && <p role="alert">{error}</p>}
      <div className="qi-editor-total"><span>Total</span><strong>{IDR.format(total)}</strong></div>
      <div className="qi-editor-actions">{actions}</div>
    </footer>
    {confirmation && <DeleteConfirmationDialog confirmation={confirmation} onClose={() => setConfirmation(null)} />}
  </form>
}
