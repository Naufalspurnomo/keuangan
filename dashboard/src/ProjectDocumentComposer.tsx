import { ArrowRight, Eye, Pencil, Plus, ReceiptText, Trash2, X } from 'lucide-react'
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react'

import ProjectDocumentPreview from './ProjectDocumentPreview'
import DeleteConfirmationDialog, { type DeleteConfirmation } from './DeleteConfirmationDialog'
import RupiahAmountInput from './RupiahAmountInput'
import { commercialPolicy, normalizeCommercialLine } from './commercialDocumentPolicy'
import { projectTemplateKey } from './commercialDocumentViewModel'
import { compressProjectImage } from './projectDocumentImage'
import {
  calculateDocumentTotals,
  createEmptyDocumentLine,
  validateDocumentDraft,
  type ProjectDocumentDraft,
  type ProjectDocumentRecord,
  type ProjectRecord,
  type ReceiptAllocation,
  type ReceiptOptions,
} from './projectDocuments'

interface ProjectDocumentComposerProps {
  project: ProjectRecord
  document: ProjectDocumentDraft | ProjectDocumentRecord
  writesEnabled: boolean
  saving?: boolean
  receiptOptions?: ReceiptOptions | null
  focusReceiptSelection?: boolean
  compactInvoiceReceipt?: boolean
  onOpenTransactions?: () => void
  onRecordPayment?: () => void
  onSave: (document: ProjectDocumentDraft) => boolean | void | Promise<boolean | void>
  onSaveAndIssue?: (document: ProjectDocumentDraft) => boolean | void | Promise<boolean | void>
  onClose: () => void
}

function draftFrom(document: ProjectDocumentDraft | ProjectDocumentRecord, project: ProjectRecord): ProjectDocumentDraft {
  const { id, project_id, type, invoice_kind, applies_to_invoice_id, issue_date, due_date, valid_until, notes, payment_terms, prepared_by, client_signatory, project_image_url, lines, discount_mode, discount_value, tax_percent, allocations } = document
  const policy = commercialPolicy(document.template_key || projectTemplateKey(project))
  const commercialLines = lines.map((line) => {
    if (id || type === 'receipt' || line.pricing_mode) return { ...line }
    return policy.pricing_mode === 'fixed_artwork'
      ? { ...line, quantity: '1', unit: 'artwork', pricing_mode: policy.pricing_mode, display_quantity: '1', width: '', height: '', dimension_unit: 'm' as const }
      : { ...line, quantity: '', unit: 'm²', pricing_mode: policy.pricing_mode, width: '', height: '', dimension_unit: 'm' as const, billed_area_m2: '', area_rounding: 'half_up' as const }
  })
  return { id, project_id, type, invoice_kind, applies_to_invoice_id, issue_date, due_date, valid_until, notes, payment_terms, prepared_by, client_signatory, project_image_url, template_key: policy.template_key, template_version: document.template_version || policy.template_version, payment_profile_key: document.payment_profile_key || project.issuer_key, lines: commercialLines, discount_mode, discount_value, tax_percent, allocations: allocations.map((allocation) => ({ ...allocation })) }
}

export default function ProjectDocumentComposer({ project, document, writesEnabled, saving = false, receiptOptions = null, focusReceiptSelection = false, compactInvoiceReceipt = false, onSave, onSaveAndIssue, onClose, onOpenTransactions, onRecordPayment }: ProjectDocumentComposerProps) {
  const [draft, setDraft] = useState(() => draftFrom(document, project))
  const [view, setView] = useState<'edit' | 'preview'>('edit')
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState('')
  const [imageProcessing, setImageProcessing] = useState(false)
  const [showAllReceiptSources, setShowAllReceiptSources] = useState(!focusReceiptSelection)
  const [showExtraReceiptDetails, setShowExtraReceiptDetails] = useState(false)
  const [receiptNotice, setReceiptNotice] = useState('')
  const [deleteConfirmation, setDeleteConfirmation] = useState<DeleteConfirmation | null>(null)
  const alertRef = useRef<HTMLParagraphElement>(null)

  useEffect(() => {
    setDraft(draftFrom(document, project))
    setDirty(false)
    setError('')
    setReceiptNotice('')
  }, [document, project])
  useEffect(() => { setShowAllReceiptSources(!focusReceiptSelection) }, [document.id, focusReceiptSelection])
  const policy = commercialPolicy(draft.template_key || projectTemplateKey(project))

  const change = <K extends keyof ProjectDocumentDraft>(key: K, value: ProjectDocumentDraft[K]) => {
    setDraft((current) => ({ ...current, [key]: value }))
    setDirty(true)
    setError('')
  }
  const uploadImage = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget
    const file = input.files?.[0]
    if (!file) return
    setImageProcessing(true)
    setError('')
    try { change('project_image_url', await compressProjectImage(file)) }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Gambar Project gagal diproses.') }
    finally { setImageProcessing(false); input.value = '' }
  }
  const changeLine = (index: number, key: keyof ProjectDocumentDraft['lines'][number], value: string | number | null) => {
    setDraft((current) => ({ ...current, lines: current.lines.map((line, lineIndex) => lineIndex === index ? { ...line, [key]: value, ...(key === 'display_quantity' ? { quantity: String(value) } : {}), ...(key === 'billed_area_m2' ? { quantity: String(value), width: null, height: null, raw_area_m2: null, dimension_unit: null, area_rounding: 'half_up' as const, area_override_reason: null } : {}) } : line) }))
    setDirty(true)
    setError('')
  }
  const receiptAvailable = (candidate: ReceiptAllocation) => draft.applies_to_invoice_id && candidate.invoice_available_amounts
    ? candidate.invoice_available_amounts[draft.applies_to_invoice_id] ?? 0
    : candidate.available_amount ?? candidate.amount
  const changeReceiptInvoice = (invoiceId: string | null) => {
    let adjusted = false
    const allocations = draft.allocations.flatMap((item) => {
      const candidate = receiptOptions?.transactions.find((row) => row.source_key === item.source_key)
      const available = candidate ? (invoiceId && candidate.invoice_available_amounts ? candidate.invoice_available_amounts[invoiceId] ?? 0 : candidate.available_amount ?? candidate.amount) : 0
      if (available <= 0) { adjusted = true; return [] }
      if (item.amount > available) { adjusted = true; return [{ ...item, amount: available }] }
      return [item]
    })
    setDraft({ ...draft, applies_to_invoice_id: invoiceId, allocations })
    setDirty(true)
    setError('')
    setReceiptNotice(adjusted ? 'Pilihan pembayaran disesuaikan dengan invoice.' : '')
  }
  const toggleAllocation = (sourceKey: string, enabled: boolean) => {
    const candidate = receiptOptions?.transactions.find((item) => item.source_key === sourceKey)
    if (!candidate) return
    change('allocations', enabled
      ? [...draft.allocations, { ...candidate, amount: receiptAvailable(candidate) }]
      : draft.allocations.filter((item) => item.source_key !== sourceKey))
  }
  const changeAllocationAmount = (sourceKey: string, amount: number) => {
    change('allocations', draft.allocations.map((item) => item.source_key === sourceKey ? { ...item, amount } : item))
  }
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (saving || imageProcessing) return
    try {
      if (draft.project_image_url && !/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(draft.project_image_url)) throw new Error('Gambar Project harus berupa data PNG atau JPEG.')
      const commercial = draft.type === 'receipt' ? draft : { ...draft, lines: draft.lines.map((line) => normalizeCommercialLine(line, policy)) }
      const clean = validateDocumentDraft(commercial)
      setError('')
      const issueNow = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('data-document-action') === 'issue'
      const saved = await (issueNow && onSaveAndIssue ? onSaveAndIssue(clean) : onSave(clean))
      if (saved !== false) setDirty(false)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Dokumen belum dapat disimpan.')
      requestAnimationFrame(() => alertRef.current?.focus())
    }
  }
  const close = () => {
    if (dirty) {
      setDeleteConfirmation({ title: 'Buang perubahan?', description: 'Perubahan yang belum disimpan akan hilang.', confirmLabel: 'Buang perubahan', busyLabel: 'Menutup…', onConfirm: onClose })
      return
    }
    onClose()
  }
  const typeName = draft.type === 'sales_order' ? 'sales order' : draft.type === 'invoice' ? 'invoice' : 'kuitansi'
  let total: number | null = null
  let calculationError = ''
  let previewDraft = draft
  try {
    previewDraft = draft.type === 'receipt' ? draft : { ...draft, lines: draft.lines.map((line) => normalizeCommercialLine(line, policy)) }
    total = calculateDocumentTotals(previewDraft).total
  }
  catch (reason) { calculationError = reason instanceof Error ? reason.message : 'Perhitungan dokumen tidak valid.' }
  const money = total === null ? '—' : new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 }).format(total).replace(/\s/g, '')
  const receiptIsNew = draft.type === 'receipt' && !document.id
  const hasReceiptSources = Boolean(receiptOptions?.transactions.some((candidate) => receiptAvailable(candidate) > 0) || draft.allocations.length)
  const receiptReady = !receiptIsNew || draft.allocations.length > 0
  const allReceiptSources = (receiptOptions?.transactions ?? []).filter((candidate) => receiptAvailable(candidate) > 0 || draft.allocations.some((item) => item.source_key === candidate.source_key))
  const visibleReceiptSources = focusReceiptSelection && draft.allocations.length > 0 && !showAllReceiptSources
    ? allReceiptSources.filter((candidate) => draft.allocations.some((item) => item.source_key === candidate.source_key))
    : allReceiptSources
  const subtitle = draft.type === 'receipt'
    ? 'Pilih pembayaran yang sudah tercatat. Nominal kuitansi diambil otomatis dari transaksi.'
    : 'Lengkapi informasi dokumen, susun item, lalu periksa hasil akhirnya.'
  const termsTitle = draft.type === 'receipt' ? 'Pihak terkait & keterangan' : 'Ketentuan & persetujuan'
  const termsHelp = draft.type === 'receipt'
    ? 'Pastikan nama penyusun, penerima, dan keterangan pembayaran sudah benar.'
    : 'Atur diskon, pajak, catatan, dan pihak yang menyetujui dokumen.'

  return <section className="document-composer document-workspace" aria-label="Penyusun dokumen">
    <header className="document-composer-head">
      <div><h2>{document.id ? `Ubah ${typeName}` : `Buat ${typeName}`}</h2><p>{subtitle}</p><div className="document-context"><span>{project.name}</span><span>{project.client_name}</span></div></div>
      <button type="button" className="icon-button" aria-label="Tutup penyusun dokumen" onClick={close}><X size={20} /></button>
    </header>

    {receiptIsNew && !hasReceiptSources ? <section className="receipt-blocked-state" aria-labelledby="receipt-blocked-title">
      <span className="receipt-blocked-icon"><ReceiptText size={28} /></span>
      <div><h3 id="receipt-blocked-title">Kuitansi belum bisa dibuat</h3><p>{draft.applies_to_invoice_id ? 'Belum ada pembayaran yang tersedia untuk invoice ini.' : 'Catat pemasukan Project terlebih dahulu. Nominal kuitansi diambil dari transaksi pemasukan.'}</p></div>
      <div className="receipt-blocked-actions"><button type="button" className="secondary-button" onClick={close}>Kembali</button>{draft.applies_to_invoice_id && <button type="button" className="secondary-button" onClick={() => changeReceiptInvoice(null)}>Pilih invoice lain</button>}{onRecordPayment && (!draft.applies_to_invoice_id || (receiptOptions?.invoices.find((item) => item.invoice_id === draft.applies_to_invoice_id)?.outstanding ?? 0) > 0) ? <button type="button" className="primary-button" onClick={onRecordPayment}>Catat pembayaran <ArrowRight size={16} /></button> : onOpenTransactions && !draft.applies_to_invoice_id ? <button type="button" className="primary-button" onClick={onOpenTransactions}>Buka transaksi Project <ArrowRight size={16} /></button> : null}</div>
    </section> : <>
    <div className="document-view-tabs" role="tablist" aria-label="Tampilan dokumen">
      <button type="button" role="tab" aria-selected={view === 'edit'} onClick={() => setView('edit')}><Pencil size={16} /> Edit</button>
      <button type="button" role="tab" aria-selected={view === 'preview'} onClick={() => setView('preview')}><Eye size={16} /> Pratinjau</button>
    </div>
    <div className="document-composer-layout">
      <form className={`document-editor${view === 'preview' ? ' mobile-hidden-panel' : ''}`} onSubmit={submit} noValidate>
        {error && <p ref={alertRef} tabIndex={-1} role="alert" className="form-error">{error}</p>}
        <fieldset className="document-editor-fields" disabled={saving || imageProcessing}>
        <section className="document-form-section" aria-label={focusReceiptSelection ? 'Tanggal kuitansi' : undefined} aria-labelledby={!focusReceiptSelection ? 'document-detail-heading' : undefined}>
          {!focusReceiptSelection && <div className="document-section-heading"><span>1</span><div><h3 id="document-detail-heading">Detail {typeName}</h3><p>Tanggal dan jenis tagihan yang terlihat pada dokumen.</p></div></div>}
          <div className="document-field-grid">
          {!focusReceiptSelection && <div className="document-type-summary"><small>Jenis dokumen</small><strong>{draft.type === 'sales_order' ? 'Sales Order' : draft.type === 'invoice' ? 'Invoice' : 'Kuitansi'}</strong></div>}
          {draft.type === 'invoice' && <label>Tahap invoice<select aria-label="Tahap invoice" value={draft.invoice_kind ?? 'DP'} onChange={(event) => change('invoice_kind', event.target.value as ProjectDocumentDraft['invoice_kind'])}><option value="DP">DP</option><option value="PROGRESS">Progress</option><option value="FINAL">Final</option></select></label>}
          <label>{focusReceiptSelection ? 'Tanggal kuitansi' : 'Tanggal dokumen'}<input type="date" value={draft.issue_date} onChange={(event) => change('issue_date', event.target.value)} /></label>
          {draft.type === 'invoice' && <label>Jatuh tempo<input type="date" value={draft.due_date ?? ''} onChange={(event) => change('due_date', event.target.value || null)} /></label>}
          {draft.type === 'sales_order' && <label>Berlaku sampai<input type="date" value={draft.valid_until ?? ''} onChange={(event) => change('valid_until', event.target.value || null)} /></label>}
          </div>
        </section>

        {draft.type !== 'receipt' ? <section className="document-lines document-form-section" aria-labelledby="document-lines-heading"><div className="document-section-heading"><span>2</span><div><h3 id="document-lines-heading">Item & harga</h3><p>Masukkan pekerjaan yang ditagihkan. Total dihitung otomatis.</p></div></div>
          {draft.lines.map((line, index) => <div className="document-line" key={line.id}>
            <label className="line-description">Deskripsi item {index + 1}<input aria-label={`Deskripsi item ${index + 1}`} value={line.description} onChange={(event) => changeLine(index, 'description', event.target.value)} /></label>
            {(!line.pricing_mode || line.pricing_mode === 'legacy_generic') ? <>
              <label>Kuantitas<input aria-label={`Kuantitas item ${index + 1}`} inputMode="decimal" value={line.quantity} onChange={(event) => changeLine(index, 'quantity', event.target.value)} /></label>
              <label>Satuan<input aria-label={`Satuan item ${index + 1}`} value={line.unit} onChange={(event) => changeLine(index, 'unit', event.target.value)} /></label>
            </> : policy.pricing_mode === 'fixed_artwork' ? <>
              <label>Jumlah artwork<input aria-label={`Jumlah artwork item ${index + 1}`} type="number" min="1" step="1" value={line.display_quantity ?? line.quantity} onChange={(event) => changeLine(index, 'display_quantity', event.target.value)} /></label>

              <RupiahAmountInput label={`Harga awal item ${index + 1}`} value={line.original_price ?? null} required={false} disabled={saving || imageProcessing} onChange={(amount) => changeLine(index, 'original_price', amount)} />
            </> : <>
              <label>Luas tagihan (m²)<input aria-label={`Luas tagihan item ${index + 1} (m²)`} inputMode="decimal" value={line.billed_area_m2 ?? line.quantity} onChange={(event) => changeLine(index, 'billed_area_m2', event.target.value)} /></label>
              {(Boolean(line.width && line.height) || line.area_rounding === 'manual_override') && <>
                <label>Pembulatan<select aria-label={`Pembulatan luas item ${index + 1}`} value={line.area_rounding ?? 'half_up'} onChange={(event) => changeLine(index, 'area_rounding', event.target.value as 'exact' | 'half_up' | 'truncate' | 'manual_override')}><option value="exact">Exact</option><option value="half_up">Half-up</option><option value="truncate">Potong</option><option value="manual_override">Override manual</option></select></label>
                {line.area_rounding === 'manual_override' && <label>Alasan penyesuaian luas<input aria-label={`Alasan penyesuaian luas item ${index + 1}`} value={line.area_override_reason ?? ''} onChange={(event) => changeLine(index, 'area_override_reason', event.target.value)} required /></label>}
              </>}
            </>}
            <RupiahAmountInput label={`${!line.pricing_mode || line.pricing_mode === 'legacy_generic' ? 'Harga' : policy.labels.unit_price} item ${index + 1}`} value={line.unit_price} required={false} disabled={saving || imageProcessing} onChange={(amount) => changeLine(index, 'unit_price', amount ?? 0)} />
            {policy.pricing_mode !== 'fixed_artwork' && <label>Diskon %<input aria-label={`Diskon item ${index + 1}`} inputMode="decimal" value={line.discount_percent} onChange={(event) => changeLine(index, 'discount_percent', event.target.value)} /></label>}
            <button type="button" className="icon-button danger" aria-label={`Hapus item ${index + 1}`} disabled={draft.lines.length === 1} onClick={() => setDeleteConfirmation({ title: 'Hapus item dokumen?', description: 'Item ini akan dihapus dari dokumen yang sedang diedit.', details: [{ label: 'Item', value: line.description.trim() || `Item ${index + 1}` }], consequence: 'Total dokumen akan dihitung ulang.', confirmLabel: 'Hapus item', onConfirm: () => change('lines', draft.lines.filter((item) => item.id !== line.id)) })}><Trash2 size={17} /></button>
          </div>)}
          <button type="button" className="icon-button document-add-item" aria-label="Tambah item" onClick={() => change('lines', [...draft.lines, draftFrom({ ...draft, id: null, lines: [createEmptyDocumentLine()] }, project).lines[0]])}><Plus size={17} /></button>
        </section> : <section className="receipt-allocation-note document-form-section" aria-labelledby="receipt-allocation-heading"><div className="document-section-heading">{!focusReceiptSelection && <span>2</span>}<div><h3 id="receipt-allocation-heading">{focusReceiptSelection ? 'Pembayaran' : 'Pilih pembayaran untuk kuitansi'}</h3><p>{focusReceiptSelection ? 'Periksa pembayaran yang dipilih.' : 'Centang transaksi yang akan dibuktikan oleh kuitansi ini.'}</p></div></div>
          {document.id ? <>
            <p>Invoice tujuan dan transaksi dikunci setelah kuitansi dibuat. Untuk koreksi, batalkan kuitansi lalu buat kuitansi baru.</p>
            <div className="receipt-candidates">{draft.allocations.map((allocation) => <div key={allocation.source_key}><span>{allocation.transaction_date || 'Tanpa tanggal'} · {allocation.description}</span><strong>{allocation.amount.toLocaleString('id-ID')}</strong></div>)}</div>
          </> : <>
            {compactInvoiceReceipt && draft.applies_to_invoice_id ? <p className="receipt-invoice-target">Invoice <strong>{receiptOptions?.invoices.find((invoice) => invoice.invoice_id === draft.applies_to_invoice_id)?.official_number}</strong></p> : <label className="receipt-invoice-target">Hubungkan ke invoice <span className="field-help">Opsional. Pilih invoice bila pembayaran ini khusus untuk tagihan tertentu.</span><select aria-label="Invoice tujuan" value={draft.applies_to_invoice_id ?? ''} onChange={(event) => changeReceiptInvoice(event.target.value || null)}><option value="">Tidak dihubungkan ke invoice</option>{receiptOptions?.invoices.map((invoice) => <option key={invoice.invoice_id} value={invoice.invoice_id}>{invoice.invoice_kind} · {invoice.official_number} · sisa {invoice.outstanding.toLocaleString('id-ID')}</option>)}</select></label>}
            {receiptNotice && <p role="status">{receiptNotice}</p>}
            <div className="receipt-candidates">{visibleReceiptSources.map((candidate) => {
              const selected = draft.allocations.find((item) => item.source_key === candidate.source_key)
              const amount = receiptAvailable(candidate)
              return <article key={candidate.source_key} className={`receipt-candidate${selected ? ' selected' : ''}`}><label className="receipt-candidate-check"><input type="checkbox" checked={Boolean(selected)} onChange={(event) => toggleAllocation(candidate.source_key, event.target.checked)} /><span><strong>{candidate.description}</strong><small>{candidate.transaction_date || 'Tanpa tanggal'} · tersedia Rp {amount.toLocaleString('id-ID')}</small></span></label><RupiahAmountInput label={`Nominal kuitansi ${candidate.description}`} value={selected?.amount ?? amount} required={false} disabled={!selected || saving} onChange={(nextAmount) => changeAllocationAmount(candidate.source_key, nextAmount ?? 0)} /></article>
            })}</div>
            {focusReceiptSelection && !showAllReceiptSources && allReceiptSources.length > visibleReceiptSources.length && <button type="button" className="secondary-button receipt-more-sources" onClick={() => setShowAllReceiptSources(true)}>Pilih pembayaran lain ({allReceiptSources.length - visibleReceiptSources.length})</button>}
            {!draft.allocations.length && <p className="receipt-selection-hint" role="status">Pilih minimal satu pembayaran untuk mengaktifkan pratinjau dan penyimpanan.</p>}
          </>}
        </section>}

        {focusReceiptSelection && <button type="button" className="secondary-button receipt-extra-toggle" aria-expanded={showExtraReceiptDetails} onClick={() => setShowExtraReceiptDetails((value) => !value)}>Keterangan tambahan</button>}
        {(!focusReceiptSelection || showExtraReceiptDetails) && <section className="document-form-section" aria-labelledby="document-terms-heading">
          <div className="document-section-heading"><span>3</span><div><h3 id="document-terms-heading">{termsTitle}</h3><p>{termsHelp}</p></div></div>
          <div className="document-field-grid">
          {draft.type !== 'receipt' && draft.invoice_kind !== 'FINAL' && <>
            <label>Diskon dokumen<select value={draft.discount_mode} onChange={(event) => change('discount_mode', event.target.value as ProjectDocumentDraft['discount_mode'])}><option value="none">Tanpa diskon</option><option value="fixed">Nominal</option><option value="percent">Persen</option></select></label>
            {draft.discount_mode === 'fixed'
              ? <RupiahAmountInput label="Nilai diskon" value={Number.isSafeInteger(Number(draft.discount_value)) ? Number(draft.discount_value) : null} required={false} disabled={saving || imageProcessing} onChange={(amount) => change('discount_value', String(amount ?? ''))} />
              : draft.discount_mode === 'percent' && <label>Nilai diskon (%)<input inputMode="decimal" value={draft.discount_value} onChange={(event) => change('discount_value', event.target.value)} /></label>}
            <label>Pajak persen<input aria-label="Pajak persen" inputMode="decimal" value={draft.tax_percent} onChange={(event) => change('tax_percent', event.target.value)} /></label>
          </>}
          <label>Disiapkan oleh <span className="field-help">Nama tim Hollawall yang membuat dokumen.</span><input value={draft.prepared_by} onChange={(event) => change('prepared_by', event.target.value)} placeholder="Nama penyusun" /></label>
          <label>{draft.type === 'receipt' ? 'Diterima oleh' : 'Penanda tangan klien'} <span className="field-help">Nama pihak klien yang menerima atau menyetujui.</span><input value={draft.client_signatory} onChange={(event) => change('client_signatory', event.target.value)} placeholder="Nama pihak klien" /></label>
          </div>
          <div className="document-text-grid">
            <label>{draft.type === 'receipt' ? 'Keterangan pembayaran' : 'Catatan'} <span className="field-help">{draft.type === 'receipt' ? 'Contoh: Pelunasan termin pertama.' : 'Informasi tambahan yang tampil di bawah total.'}</span><textarea aria-label="Catatan" value={draft.notes} onChange={(event) => change('notes', event.target.value)} placeholder={draft.type === 'receipt' ? 'Tulis keterangan bila diperlukan' : 'Tulis catatan bila diperlukan'} /></label>
            {draft.type !== 'receipt' && <label>Syarat pembayaran <span className="field-help">Contoh: DP 50%, pelunasan sebelum pengiriman.</span><textarea value={draft.payment_terms} onChange={(event) => change('payment_terms', event.target.value)} placeholder="Tulis ketentuan pembayaran" /></label>}
          </div>
          {draft.type !== 'receipt' && <div className="document-optional"><label>Gambar Project (PNG/JPEG) <span className="field-help">Opsional. Gambar akan dikompresi sebelum disimpan.</span><input aria-label="Gambar Project" type="file" accept="image/png,image/jpeg" disabled={saving || imageProcessing} onChange={uploadImage} /></label>{imageProcessing && <p role="status">Memproses gambar…</p>}{draft.project_image_url && <div className="quotation-image-preview"><img src={draft.project_image_url} alt="Pratinjau gambar Project" /><button type="button" className="secondary-button" disabled={saving || imageProcessing} onClick={() => setDeleteConfirmation({ title: 'Hapus gambar Project?', description: 'Gambar akan dihapus dari dokumen yang sedang diedit.', consequence: 'Perubahan berlaku setelah draf disimpan.', confirmLabel: 'Hapus gambar', onConfirm: () => change('project_image_url', null) })}>Hapus gambar</button></div>}</div>}
        </section>}
        </fieldset>
        <div className="document-save-bar">
          <div aria-label={`Total ${typeName}`} className="document-live-total"><span>{draft.type === 'receipt' && !receiptReady ? 'Pembayaran belum dipilih' : calculationError ? 'Periksa nilai item' : `Total ${typeName}`}</span><strong>{draft.type === 'receipt' && !receiptReady ? '—' : calculationError ? '—' : money}</strong>{calculationError && <small>{calculationError}</small>}</div>
          <div>{!writesEnabled && <span className="write-disabled-note">Penyimpanan dokumen belum diaktifkan.</span>}<button type="button" className="secondary-button" onClick={close} disabled={saving || imageProcessing}>Batal</button><button type="submit" className={onSaveAndIssue ? 'secondary-button' : 'primary-button'} disabled={!writesEnabled || saving || imageProcessing || !receiptReady}>{imageProcessing ? 'Memproses gambar…' : saving ? 'Menyimpan…' : 'Simpan draf'}</button>{onSaveAndIssue && <button type="submit" data-document-action="issue" className="primary-button" disabled={!writesEnabled || saving || imageProcessing || !receiptReady}>{saving ? 'Memproses…' : 'Simpan & terbitkan'}</button>}</div>
        </div>
      </form>
      <aside className={`document-preview-pane${view === 'edit' ? ' mobile-hidden-panel' : ''}`} aria-label={`Pratinjau ${typeName}`}><div className="document-preview-label"><span>PRATINJAU LANGSUNG · {policy.template_key.toUpperCase()}</span><small>{calculationError ? 'Periksa nilai item' : receiptReady ? `${policy.page_size} · terbarui otomatis` : 'Menunggu pembayaran'}</small></div>{receiptReady && !calculationError ? <ProjectDocumentPreview project={project} document={previewDraft} /> : <section className="document-preview-empty"><ReceiptText size={28} /><h3>{calculationError ? 'Pratinjau perlu diperbaiki' : 'Pratinjau belum tersedia'}</h3><p>{calculationError || 'Pilih pembayaran di sebelah kiri. Total dan isi kuitansi akan muncul otomatis.'}</p></section>}</aside>
    </div>
    </>}
    {deleteConfirmation && <DeleteConfirmationDialog confirmation={deleteConfirmation} onClose={() => setDeleteConfirmation(null)} />}
  </section>
}

export type { ProjectDocumentComposerProps }
