import { useState } from 'react'

import CommercialLinesEditor from './CommercialLinesEditor'
import DocumentEditorShell from './DocumentEditorShell'
import ProjectDocumentPreview from './ProjectDocumentPreview'
import ProjectImageField from './ProjectImageField'
import RupiahAmountInput from './RupiahAmountInput'
import { commercialPolicy, normalizeCommercialLine } from './commercialDocumentPolicy'
import { previewTotals, projectTemplateKey } from './commercialDocumentViewModel'
import { newCommercialLine } from './commercialLines'
import { calculateDocumentTotals, type ProjectDocumentDraft, type ProjectQuotation, type ProjectQuotationValues, type ProjectRecord } from './projectDocuments'
import { jakartaToday } from './transactionApi'

export type QuotationEditorMode = 'create' | 'edit'

export function quotationValues(project: ProjectRecord, item?: ProjectQuotation | null): ProjectQuotationValues {
  const policy = commercialPolicy(item?.template_key || projectTemplateKey(project))
  return {
    template_key: policy.template_key,
    template_version: item?.template_version ?? policy.template_version,
    payment_profile_key: item?.payment_profile_key ?? project.issuer_key,
    recipient_name: item?.recipient_name ?? project.client_name,
    recipient_company: item?.recipient_company ?? project.client_company,
    recipient_address: item?.recipient_address ?? project.client_address,
    recipient_contact: item?.recipient_contact ?? project.client_contact,
    project_name: item?.project_name || project.name,
    subject: item?.subject || `Penawaran ${project.name}`,
    valid_until: item?.valid_until ?? null,
    project_image_url: item?.project_image_url ?? null,
    lines: item?.lines?.length ? item.lines.map((line) => ({ ...line })) : [newCommercialLine(policy.template_key)],
    discount_mode: item?.discount_mode ?? 'none',
    discount_value: item?.discount_value ?? '0',
    tax_percent: item?.tax_percent ?? '0',
    deposit_percent: item?.deposit_percent || policy.default_deposit_percent,
    payment_terms: item?.payment_terms ?? '',
    content_notes: item?.content_notes ?? '',
    amount: item?.amount ?? 0,
  }
}

function validUntil(days: number) {
  const date = new Date(`${jakartaToday()}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

function jakartaDate(timestamp?: string | null) {
  return timestamp ? new Date(timestamp).toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' }) : undefined
}

/** A quotation prints on the offer sheet (the old Sales Order layout). */
export function quotationSheet(project: ProjectRecord, values: ProjectQuotationValues, issued?: ProjectQuotation) {
  const policy = commercialPolicy(values.template_key || projectTemplateKey(project))
  const document: ProjectDocumentDraft & { number: string | null } = {
    id: null, project_id: project.id, type: 'sales_order', invoice_kind: null, applies_to_invoice_id: null,
    issue_date: jakartaDate(issued?.issued_at ?? issued?.sent_at) ?? jakartaToday(), due_date: null,
    valid_until: values.valid_until ?? validUntil(policy.default_validity_days),
    notes: values.content_notes, payment_terms: values.payment_terms, prepared_by: '', client_signatory: '',
    project_image_url: values.project_image_url, template_key: values.template_key, template_version: values.template_version,
    payment_profile_key: values.payment_profile_key, lines: values.lines, discount_mode: values.discount_mode,
    discount_value: values.discount_value, tax_percent: values.tax_percent, deposit_percent: values.deposit_percent, allocations: [],
    number: issued?.official_number ?? null,
  }
  return {
    document,
    project: {
      ...project, name: values.project_name.trim() || project.name, client_name: values.recipient_name,
      client_company: values.recipient_company, client_address: values.recipient_address, client_contact: values.recipient_contact,
    },
  }
}

export default function QuotationEditor({ project, mode, source, seedLines, busy, saveError, onSave, onClose }: {
  project: ProjectRecord
  mode: QuotationEditorMode
  source: ProjectQuotation | null
  /** Work already written on an older Sales Order, so it is not typed twice. */
  seedLines?: ProjectQuotationValues['lines']
  busy: boolean
  saveError: string
  onSave: (values: ProjectQuotationValues) => void
  onClose: () => void
}) {
  const [values, setValues] = useState(() => {
    const initial = quotationValues(project, source)
    return seedLines?.length ? { ...initial, lines: seedLines.map((line) => ({ ...line })) } : initial
  })
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState('')
  const template = values.template_key || projectTemplateKey(project)
  const policy = commercialPolicy(template)
  const sheet = quotationSheet(project, values)
  const total = previewTotals(sheet.document, policy.template_key).total
  const change = (next: Partial<ProjectQuotationValues>) => { setValues((current) => ({ ...current, ...next })); setDirty(true); setError('') }

  const submit = () => {
    try {
      if (!values.recipient_name.trim()) throw new Error('Nama klien harus diisi.')
      if (!values.project_name.trim() || !values.subject.trim()) throw new Error('Nama project dan judul harus diisi.')
      if (!(values.deposit_percent >= 1 && values.deposit_percent <= 99)) throw new Error('DP harus 1 sampai 99%.')
      const lines = values.lines.map((line) => normalizeCommercialLine(line, policy))
      const { total: amount } = calculateDocumentTotals({ ...sheet.document, lines })
      if (amount <= 0) throw new Error('Total harus lebih dari Rp 0.')
      onSave({ ...values, lines, amount })
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Isian belum lengkap.') }
  }

  return <DocumentEditorShell
    title={mode === 'create' ? 'Quotation baru' : 'Edit quotation'}
    label="Editor quotation" total={total} dirty={dirty} busy={busy} error={error || saveError} onClose={onClose} onSubmit={submit}
    preview={<ProjectDocumentPreview project={sheet.project} document={sheet.document} title="Quotation" />}
    actions={<button type="submit" className="primary-button" disabled={busy}>{busy ? 'Menyimpan…' : 'Simpan'}</button>}
  >
    <fieldset className="qi-group" disabled={busy}>
      <label className="is-wide"><span>Judul</span><input value={values.subject} onChange={(event) => change({ subject: event.target.value })} /></label>
      <details className="qi-details" open={!values.recipient_name.trim() || undefined}>
        <summary><span>Klien</span><strong>{[values.recipient_company, values.recipient_name].filter((text) => text.trim()).join(' · ') || 'Belum diisi'}</strong></summary>
        <div className="qi-fields">
          <label><span>Nama</span><input aria-label="Nama klien" value={values.recipient_name} onChange={(event) => change({ recipient_name: event.target.value })} /></label>
          <label><span>Perusahaan</span><input value={values.recipient_company} onChange={(event) => change({ recipient_company: event.target.value })} /></label>
          <label><span>Kontak</span><input value={values.recipient_contact} onChange={(event) => change({ recipient_contact: event.target.value })} /></label>
          <label><span>Nama project</span><input value={values.project_name} onChange={(event) => change({ project_name: event.target.value })} /></label>
          <label className="is-wide"><span>Alamat</span><textarea rows={2} value={values.recipient_address} onChange={(event) => change({ recipient_address: event.target.value })} /></label>
        </div>
      </details>
    </fieldset>
    <CommercialLinesEditor lines={values.lines} templateKey={template} disabled={busy} onChange={(lines) => change({ lines })} />
    <fieldset className="qi-group" disabled={busy}>
      <div className="qi-fields is-three">
        <label><span>DP %</span><input aria-label="DP %" inputMode="numeric" value={values.deposit_percent || ''} onChange={(event) => change({ deposit_percent: Number(event.target.value.replace(/\D/g, '')) })} /></label>
        <label><span>Pajak %</span><input aria-label="Pajak %" inputMode="decimal" value={values.tax_percent} onChange={(event) => change({ tax_percent: event.target.value })} /></label>
        <DiscountField mode={values.discount_mode} value={values.discount_value} disabled={busy} onChange={(discount_mode, discount_value) => change({ discount_mode, discount_value })} />
      </div>
      <ProjectImageField value={values.project_image_url} disabled={busy} onChange={(project_image_url) => change({ project_image_url })} onError={setError} />
      <details className="qi-details" open={Boolean(values.payment_terms || values.content_notes) || undefined}>
        <summary><span>Ketentuan & catatan</span></summary>
        <div className="qi-fields">
          <label className="is-wide"><span>Ketentuan pembayaran</span><textarea rows={3} value={values.payment_terms} onChange={(event) => change({ payment_terms: event.target.value })} /></label>
          <label className="is-wide"><span>Catatan</span><textarea rows={3} value={values.content_notes} onChange={(event) => change({ content_notes: event.target.value })} /></label>
        </div>
      </details>
    </fieldset>
  </DocumentEditorShell>
}

export function DiscountField({ mode, value, disabled, onChange }: {
  mode: ProjectQuotationValues['discount_mode']
  value: string
  disabled: boolean
  onChange: (mode: ProjectQuotationValues['discount_mode'], value: string) => void
}) {
  const unit = mode === 'percent' ? 'percent' : 'fixed'
  const amount = Number.isSafeInteger(Number(value)) ? Number(value) : 0
  return <div className="qi-discount">
    {unit === 'fixed'
      ? <RupiahAmountInput caption="Diskon" label="Diskon" value={mode === 'fixed' && amount ? amount : null} required={false} disabled={disabled} onChange={(next) => onChange(next ? 'fixed' : 'none', String(next ?? 0))} />
      : <label><span>Diskon</span><input aria-label="Diskon" inputMode="decimal" value={value} disabled={disabled} onChange={(event) => onChange('percent', event.target.value)} /></label>}
    <select aria-label="Jenis diskon" value={unit} disabled={disabled} onChange={(event) => event.target.value === 'percent' ? onChange('percent', '0') : onChange('none', '0')}><option value="fixed">Rp</option><option value="percent">%</option></select>
  </div>
}
