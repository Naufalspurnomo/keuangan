import { ReceiptText } from 'lucide-react'
import { useEffect, useState } from 'react'

import CommercialLinesEditor from './CommercialLinesEditor'
import DocumentEditorShell from './DocumentEditorShell'
import ProjectDocumentPreview, { type PreviewAgreement } from './ProjectDocumentPreview'
import ProjectImageField from './ProjectImageField'
import { DiscountField } from './QuotationEditor'
import RupiahAmountInput from './RupiahAmountInput'
import { commercialPolicy, normalizeCommercialLine } from './commercialDocumentPolicy'
import { previewTotals, projectTemplateKey } from './commercialDocumentViewModel'
import {
  validateDocumentDraft,
  type InvoiceKind,
  type ProjectDocumentDraft,
  type ProjectDocumentRecord,
  type ProjectRecord,
  type ReceiptAllocation,
  type ReceiptOptions,
} from './projectDocuments'

const IDR = new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 })
const DATE = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const KINDS: Array<[InvoiceKind, string]> = [['DP', 'DP'], ['PROGRESS', 'Termin'], ['FINAL', 'Pelunasan']]

interface ProjectDocumentComposerProps {
  project: ProjectRecord
  document: ProjectDocumentDraft | ProjectDocumentRecord
  writesEnabled: boolean
  saving?: boolean
  saveError?: string
  receiptOptions?: ReceiptOptions | null
  /** What a final invoice bills: everything not invoiced yet. */
  residual?: number | null
  invoiceNumber?: string
  agreement?: PreviewAgreement
  onSave: (document: ProjectDocumentDraft, issue: boolean) => void
  onClose: () => void
  onDiscard?: () => void
  onRecordPayment?: () => void
}

function editable(document: ProjectDocumentDraft | ProjectDocumentRecord, project: ProjectRecord): ProjectDocumentDraft {
  const policy = commercialPolicy(document.template_key || projectTemplateKey(project))
  const { id, project_id, type, invoice_kind, applies_to_invoice_id, issue_date, due_date, valid_until, notes, payment_terms, prepared_by, client_signatory, project_image_url, lines, discount_mode, discount_value, tax_percent, deposit_percent, allocations } = document
  return {
    id, project_id, type, invoice_kind, applies_to_invoice_id, issue_date, due_date, valid_until, notes, payment_terms, prepared_by, client_signatory, project_image_url,
    discount_mode, discount_value, tax_percent, ...(deposit_percent ? { deposit_percent } : {}),
    template_key: policy.template_key,
    template_version: document.template_version || policy.template_version,
    payment_profile_key: document.payment_profile_key || project.issuer_key,
    lines: lines.map((line) => ({ ...line })),
    allocations: allocations.map((allocation) => ({ ...allocation })),
  }
}

export default function ProjectDocumentComposer({ project, document, writesEnabled, saving = false, saveError = '', receiptOptions = null, residual = null, invoiceNumber, agreement, onSave, onClose, onDiscard, onRecordPayment }: ProjectDocumentComposerProps) {
  const [draft, setDraft] = useState(() => editable(document, project))
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { setDraft(editable(document, project)); setDirty(false); setError('') }, [document, project])

  const policy = commercialPolicy(draft.template_key || projectTemplateKey(project))
  const disabled = saving || !writesEnabled
  const receipt = draft.type === 'receipt'
  const issuedEdit = 'status' in document && document.status === 'issued'
  const name = draft.type === 'sales_order' ? 'Sales Order' : receipt ? 'Kuitansi' : 'Invoice'
  const shown = draft
  const amountOnly = draft.type === 'invoice' && draft.lines.every((line) => Number(line.quantity) === 1 && line.unit !== 'artwork' && !Number(line.discount_percent))
  const total = previewTotals(shown, policy.template_key).total
  const change = (next: Partial<ProjectDocumentDraft>) => { setDraft((current) => ({ ...current, ...next })); setDirty(true); setError('') }

  // Choosing "Pelunasan" on an empty invoice suggests what is left; the amount stays editable.
  const chooseKind = (kind: InvoiceKind) => {
    const empty = draft.lines.every((line) => !Number(line.unit_price))
    change({ invoice_kind: kind, ...(kind === 'FINAL' && empty && residual && residual > 0 ? { lines: [{ id: 'final', description: 'Pelunasan akhir', quantity: '1', unit: 'termin', unit_price: residual, discount_percent: '0' }] } : {}) })
  }

  const submit = (issue: boolean) => {
    try {
      const clean = validateDocumentDraft(receipt ? shown : { ...shown, lines: shown.lines.map((line) => normalizeCommercialLine(line, policy)) })
      if (total <= 0) throw new Error('Nominal harus lebih dari Rp 0.')
      onSave(clean, issue)
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Isian belum lengkap.') }
  }

  const invoices = receiptOptions?.invoices.filter((item) => item.outstanding > 0 || item.invoice_id === draft.applies_to_invoice_id) ?? []
  const target = invoices.find((item) => item.invoice_id === draft.applies_to_invoice_id)
  const available = (candidate: ReceiptAllocation, invoiceId = draft.applies_to_invoice_id) => (invoiceId ? candidate.invoice_available_amounts?.[invoiceId] : undefined) ?? candidate.available_amount ?? candidate.amount
  // Amounts given per invoice already respect what the invoice still needs.
  const room = (allocations: ReceiptAllocation[], invoiceId: string | null, candidate: ReceiptAllocation) => {
    const invoice = invoices.find((item) => item.invoice_id === invoiceId)
    return invoice && candidate.invoice_available_amounts?.[invoice.invoice_id] === undefined ? invoice.outstanding - allocations.reduce((sum, item) => sum + item.amount, 0) : Number.POSITIVE_INFINITY
  }
  const fit = (candidates: ReceiptAllocation[], invoiceId: string | null) => candidates.reduce<ReceiptAllocation[]>((chosen, candidate) => {
    const amount = Math.min(available(candidate, invoiceId), room(chosen, invoiceId, candidate))
    return amount > 0 ? [...chosen, { ...candidate, amount }] : chosen
  }, [])
  const candidates = (receiptOptions?.transactions ?? []).filter((item) => available(item) > 0)
  const blocked = receipt && !document.id && candidates.length === 0

  if (blocked) return <section className="qi-empty" aria-label="Kuitansi">
    <ReceiptText size={28} aria-hidden="true" /><strong>Belum ada pemasukan untuk kuitansi</strong>
    <div><button type="button" className="secondary-button" onClick={onClose}>Kembali</button>{onRecordPayment && <button type="button" className="primary-button" onClick={onRecordPayment}>Catat bayar</button>}</div>
  </section>

  const issueLabel = saving ? 'Memproses…' : 'Terbitkan'
  return <DocumentEditorShell
    title={document.id ? `Edit ${name}` : `${name} baru`} label={`Editor ${name}`} total={total} dirty={dirty} busy={saving} error={error || saveError}
    onClose={onClose} onDiscard={writesEnabled ? onDiscard : undefined} onSubmit={submit}
    preview={<ProjectDocumentPreview project={project} document={issuedEdit ? { ...shown, number: (document as ProjectDocumentRecord).number } : shown} status={issuedEdit ? 'issued' : undefined} invoiceNumber={invoiceNumber ?? target?.official_number} agreement={agreement} />}
    actions={issuedEdit
      ? <button type="submit" className="primary-button" disabled={disabled}>{saving ? 'Menyimpan…' : 'Simpan perubahan'}</button>
      : <><button type="submit" className="secondary-button" disabled={disabled}>Simpan draf</button><button type="submit" data-action="issue" className="primary-button" disabled={disabled}>{issueLabel}</button></>}
  >
    {receipt ? <>
      {document.id ? <ul className="qi-picks">{draft.allocations.map((item) => <li key={item.source_key} className="is-static"><span><strong>{item.description || 'Pemasukan'}</strong>{item.transaction_date && <small>{DATE.format(new Date(`${item.transaction_date}T00:00:00Z`))}</small>}</span><b>{IDR.format(item.amount)}</b></li>)}</ul> : <>
        {invoices.length > 0 && <label className="qi-field"><span>Invoice</span><select aria-label="Invoice" value={draft.applies_to_invoice_id ?? ''} disabled={disabled} onChange={(event) => { const id = event.target.value || null; change({ applies_to_invoice_id: id, allocations: fit(draft.allocations, id) }) }}><option value="">Tanpa invoice</option>{invoices.map((item) => <option key={item.invoice_id} value={item.invoice_id}>{item.official_number} · sisa {IDR.format(item.outstanding)}</option>)}</select></label>}
        <ul className="qi-picks" aria-label="Pemasukan">{candidates.map((candidate) => {
          const selected = draft.allocations.find((item) => item.source_key === candidate.source_key)
          const others = draft.allocations.filter((item) => item.source_key !== candidate.source_key)
          return <li key={candidate.source_key} className={selected ? 'is-selected' : ''}>
            <label><input type="checkbox" checked={Boolean(selected)} disabled={disabled} onChange={(event) => {
              const amount = Math.min(available(candidate), room(others, draft.applies_to_invoice_id, candidate))
              if (event.target.checked && amount <= 0) { setError('Invoice ini sudah tertutup pemasukan lain.'); return }
              change({ allocations: event.target.checked ? [...others, { ...candidate, amount }] : others })
            }} /><span><strong>{candidate.description || 'Pemasukan'}</strong><small>{candidate.transaction_date ? `${DATE.format(new Date(`${candidate.transaction_date}T00:00:00Z`))} · ` : ''}{IDR.format(available(candidate))}</small></span></label>
            {selected && <RupiahAmountInput caption="Dipakai" label={`Nominal ${candidate.description || 'pemasukan'}`} value={selected.amount} required={false} disabled={disabled} onChange={(amount) => change({ allocations: draft.allocations.map((item) => item === selected ? { ...item, amount: amount ?? 0 } : item) })} />}
          </li>
        })}</ul>
      </>}
    </> : <>
      {draft.type === 'invoice' && <div className="qi-segment" role="radiogroup" aria-label="Tahap invoice">{KINDS.map(([kind, label]) => <button key={kind} type="button" role="radio" aria-checked={draft.invoice_kind === kind} disabled={disabled || Boolean(document.id)} onClick={() => chooseKind(kind)}>{label}</button>)}</div>}
      <CommercialLinesEditor lines={draft.lines} templateKey={policy.template_key} disabled={disabled} amountOnly={amountOnly} onChange={(lines) => change({ lines })} />
    </>}
    <fieldset className="qi-group" disabled={disabled}>
      <div className="qi-fields">
        <label><span>Tanggal</span><input type="date" aria-label="Tanggal" value={draft.issue_date} onChange={(event) => change({ issue_date: event.target.value })} /></label>
        {draft.type === 'invoice' && <label><span>Jatuh tempo</span><input type="date" aria-label="Jatuh tempo" value={draft.due_date ?? ''} onChange={(event) => change({ due_date: event.target.value || null })} /></label>}
      </div>
      <details className="qi-details">
        <summary><span>Opsi lain</span></summary>
        <div className="qi-fields">
          {!receipt && <>
            <label><span>Pajak %</span><input aria-label="Pajak %" inputMode="decimal" value={draft.tax_percent} onChange={(event) => change({ tax_percent: event.target.value })} /></label>
            <DiscountField mode={draft.discount_mode} value={draft.discount_value} disabled={disabled} onChange={(discount_mode, discount_value) => change({ discount_mode, discount_value })} />
          </>}
          <label><span>Dibuat oleh</span><input value={draft.prepared_by} onChange={(event) => change({ prepared_by: event.target.value })} /></label>
          {!receipt && <label><span>TTD klien</span><input value={draft.client_signatory} onChange={(event) => change({ client_signatory: event.target.value })} /></label>}
          {!receipt && <label className="is-wide"><span>Ketentuan pembayaran</span><textarea rows={2} value={draft.payment_terms} onChange={(event) => change({ payment_terms: event.target.value })} /></label>}
          <label className="is-wide"><span>Catatan</span><textarea aria-label="Catatan" rows={2} value={draft.notes} onChange={(event) => change({ notes: event.target.value })} /></label>
          {!receipt && <ProjectImageField value={draft.project_image_url} disabled={disabled} onChange={(project_image_url) => change({ project_image_url })} onError={setError} />}
        </div>
      </details>
    </fieldset>
  </DocumentEditorShell>
}

export type { ProjectDocumentComposerProps }
