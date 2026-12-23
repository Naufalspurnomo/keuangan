import { ArrowLeft, Ban, Check, ChevronDown, Download, ExternalLink, Link2, Pencil, Plus, RefreshCw, RotateCcw, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import { useModalDialog } from './CanonicalDebtForms'
import DeleteConfirmationDialog, { type DeleteConfirmation } from './DeleteConfirmationDialog'
import ModalLayer from './ModalLayer'
import ProjectDocumentComposer from './ProjectDocumentComposer'
import ProjectDocumentPreview, { type PreviewAgreement } from './ProjectDocumentPreview'
import QuotationDealDialog from './QuotationDealDialog'
import QuotationEditor, { quotationSheet, quotationValues, type QuotationEditorMode } from './QuotationEditor'
import { acceptedQuotation, dealValue, plannedInvoices, type PlannedInvoice } from './commercialFlow'
import { paymentSummaryErrorMessage, type ProjectDocumentApi, type ProjectDocumentCommand, type ProjectDocumentSession } from './projectDocumentApi'
import {
  createEmptyDocumentDraft,
  type InvoicePaymentSummary,
  type ProjectDocumentDraft,
  type ProjectDocumentRecord,
  type ProjectDocumentRoute,
  type ProjectPaymentSummary,
  type ProjectQuotation,
  type ProjectQuotationValues,
  type ProjectRecord,
  type ReceiptOptions,
} from './projectDocuments'
import { createProjectQuotationApi, type ProjectQuotationApi } from './projectQuotationApi'
import { jakartaToday } from './transactionApi'

const IDR = new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 })
const DATE = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Jakarta' })

export type RecentProjectPayment = { projectId: string; transactionId: string; invoiceId?: string; amount: number; receiptAmount?: number }
type ReceiptPrefill = { transactionId?: string; invoiceId?: string; receiptAmount?: number }
type Tone = 'neutral' | 'info' | 'good' | 'warn' | 'bad'

interface ProjectDocumentsWorkspaceProps {
  project: ProjectRecord
  api: ProjectDocumentApi
  session: ProjectDocumentSession
  route: ProjectDocumentRoute
  onRouteChange: (route: ProjectDocumentRoute) => void
  onNotice?: (message: string, kind?: 'success' | 'error') => void
  quotationApi?: ProjectQuotationApi
  onRecordPayment?: (invoice?: InvoicePaymentSummary) => void
  recentPayment?: RecentProjectPayment | null
  onDismissRecentPayment?: () => void
  /** Changes whenever the project's transactions change, so amounts are read again. */
  paymentRevision?: string
  onCloseDocument?: () => void
}

function dateLabel(value?: string | null) {
  if (!value) return ''
  const parsed = new Date(value.length === 10 ? `${value}T00:00:00+07:00` : value)
  return Number.isNaN(parsed.getTime()) ? value : DATE.format(parsed).replaceAll(' ', '\u00a0')
}

function failure(reason: unknown) {
  const error = reason && typeof reason === 'object' ? reason as { stale?: boolean; uncertain?: boolean; retryable?: boolean; message?: string } : {}
  return { stale: error.stale === true, uncertain: error.uncertain === true, retryable: error.retryable === true, message: error.message || 'Belum berhasil. Coba lagi.' }
}

function saveFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const anchor = window.document.createElement('a')
  anchor.href = url
  anchor.download = `${name.replaceAll('/', '-')}.pdf`
  anchor.click()
  URL.revokeObjectURL(url)
}

const QUOTATION_STATUS: Record<ProjectQuotation['status'], [string, Tone]> = {
  draft: ['Draf', 'neutral'], sent: ['Terkirim', 'info'], accepted: ['Deal', 'good'], rejected: ['Ditolak', 'bad'], revised: ['Direvisi', 'neutral'],
}
const KIND = { DP: 'DP', PROGRESS: 'Termin', FINAL: 'Pelunasan' } as const
const TYPE = { sales_order: 'Sales Order', invoice: 'Invoice', receipt: 'Kuitansi' } as const

function documentStatus(document: ProjectDocumentRecord, payment?: InvoicePaymentSummary): [string, Tone] {
  if (document.status === 'draft') return ['Draf', 'neutral']
  if (document.status === 'void') return ['Batal', 'bad']
  if (document.status === 'superseded') return ['Diganti', 'neutral']
  if (!payment) return ['Terbit', 'good']
  if (payment.outstanding <= 0) return ['Lunas', 'good']
  if (payment.due_date && payment.due_date < jakartaToday()) return ['Lewat tempo', 'bad']
  return payment.paid_total > 0 ? ['Dibayar sebagian', 'warn'] : ['Belum dibayar', 'warn']
}

function IconAction({ label, onClick, disabled, danger, children }: { label: string; onClick: () => void; disabled?: boolean; danger?: boolean; children: ReactNode }) {
  return <button type="button" className={`qi-icon${danger ? ' is-danger' : ''}`} aria-label={label} title={label.split(' ').slice(0, 1).join(' ')} disabled={disabled} onClick={onClick}>{children}</button>
}

function Row({ title, sub, status, amount, onOpen, muted, children }: {
  title: string
  sub?: string
  status?: [string, Tone]
  amount: number
  onOpen?: () => void
  muted?: boolean
  children?: ReactNode
}) {
  return <li className={`qi-row${muted ? ' is-muted' : ''}`} aria-label={title}>
    <div className="qi-row-main">{onOpen ? <button type="button" className="qi-row-open" onClick={onOpen}>{title}</button> : <strong>{title}</strong>}{sub && <small>{sub}</small>}</div>
    {status ? <span className={`qi-pill is-${status[1]}`}>{status[0]}</span> : <span />}
    <b className="qi-row-amount">{IDR.format(amount)}</b>
    <div className="qi-row-actions">{children}</div>
  </li>
}

export default function ProjectDocumentsWorkspace({ project, api, session, route, onRouteChange, onNotice, quotationApi: suppliedQuotationApi, onRecordPayment, recentPayment, onDismissRecentPayment, paymentRevision, onCloseDocument }: ProjectDocumentsWorkspaceProps) {
  const quotationApi = useMemo(() => suppliedQuotationApi ?? createProjectQuotationApi(), [suppliedQuotationApi])
  const [documents, setDocuments] = useState<ProjectDocumentRecord[]>([])
  const [quotations, setQuotations] = useState<ProjectQuotation[]>([])
  const [summary, setSummary] = useState<ProjectPaymentSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [active, setActive] = useState<ProjectDocumentRecord | ProjectDocumentDraft | null>(null)
  const [receiptOptions, setReceiptOptions] = useState<ReceiptOptions | null>(null)
  const [editor, setEditor] = useState<{ mode: QuotationEditorMode; source: ProjectQuotation | null } | null>(null)
  const [viewing, setViewing] = useState<ProjectQuotation | null>(null)
  const [dealing, setDealing] = useState<ProjectQuotation | null>(null)
  const [reason, setReason] = useState<{ title: string; confirm: string; run: (note: string) => Promise<boolean> } | null>(null)
  const [confirmation, setConfirmation] = useState<DeleteConfirmation | null>(null)
  const [retry, setRetry] = useState<(() => Promise<unknown>) | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const inFlight = useRef(false)
  const sequence = useRef(0)
  const invoicePlan = useRef<PlannedInvoice | null>(null)
  const receiptPrefill = useRef<ReceiptPrefill | null>(null)
  const pendingCreate = useRef<{ signature: string; key: string } | null>(null)

  const writable = session.capabilities.documentWrites
  const notify = useCallback((message: string, kind: 'success' | 'error' = 'success') => onNotice?.(message, kind), [onNotice])

  const load = useCallback(async () => {
    const current = ++sequence.current
    setLoading(true)
    const [documentResult, quotationResult, summaryResult] = await Promise.allSettled([
      api.listDocuments(project.id), quotationApi.list(project.id), api.getPaymentSummary(project.id),
    ])
    if (current !== sequence.current) return
    const problems: string[] = []
    if (documentResult.status === 'fulfilled') setDocuments(documentResult.value.documents)
    else problems.push('Dokumen belum bisa dimuat.')
    if (quotationResult.status === 'fulfilled') setQuotations([...quotationResult.value].sort((left, right) => right.version - left.version))
    else problems.push('Quotation belum bisa dimuat.')
    if (summaryResult.status === 'fulfilled') setSummary(summaryResult.value)
    else problems.push(paymentSummaryErrorMessage(summaryResult.reason))
    setLoadError(problems.join(' '))
    setLoaded(true)
    setLoading(false)
  }, [api, project.id, quotationApi])

  useEffect(() => {
    void load()
    return () => { sequence.current += 1 }
  }, [load, paymentRevision])

  const go = useCallback((next: Partial<ProjectDocumentRoute> = {}) => onRouteChange({ tab: 'documents', projectId: project.id, ...next }), [onRouteChange, project.id])
  const list = () => { setActive(null); setError(''); setRetry(null); if (onCloseDocument) onCloseDocument(); else go() }

  useEffect(() => {
    let cancelled = false
    setError('')
    setRetry(null)
    if (route.document) {
      if (active?.id === route.document) return
      api.getDocument(route.document)
        .then((document) => { if (!cancelled) setActive(document) })
        .catch(() => { if (!cancelled) { setActive(null); setError('Dokumen belum bisa dibuka.') } })
    } else if (route.type === 'receipt') {
      const prefill = receiptPrefill.current
      api.getReceiptOptions(project.id).then((options) => {
        if (cancelled) return
        receiptPrefill.current = null
        const draft = createEmptyDocumentDraft(project.id, 'receipt', jakartaToday())
        const invoice = options.invoices.find((item) => item.invoice_id === prefill?.invoiceId)
        const free = (item: ReceiptOptions['transactions'][number]) => (invoice ? item.invoice_available_amounts?.[invoice.invoice_id] : undefined) ?? item.available_amount ?? item.amount
        const usable = options.transactions.filter((item) => free(item) > 0)
        const wanted = prefill?.transactionId
        const chosen = wanted
          ? usable.find((item) => [item.transaction_id, item.source_key].some((key) => key === wanted || key === `canonical:${wanted}`))
          : usable.length === 1 ? usable[0] : undefined
        if (invoice && (invoice.outstanding > 0 || usable.length > 0)) draft.applies_to_invoice_id = invoice.invoice_id
        if (chosen) draft.allocations = [{ ...chosen, amount: Math.min(free(chosen), prefill?.receiptAmount ?? Infinity, draft.applies_to_invoice_id && chosen.invoice_available_amounts?.[draft.applies_to_invoice_id] === undefined ? invoice!.outstanding : Infinity) }]
        setReceiptOptions({ ...options, transactions: chosen ? [chosen, ...options.transactions.filter((item) => item !== chosen)] : options.transactions })
        setActive(draft)
      }).catch(() => { if (!cancelled) { setActive(null); setError('Pemasukan belum bisa dimuat.') } })
    } else if (route.type) {
      const plan = invoicePlan.current
      invoicePlan.current = null
      const draft = createEmptyDocumentDraft(project.id, route.type, jakartaToday())
      if (route.type === 'invoice') {
        draft.invoice_kind = plan ? plan.final ? 'FINAL' : plan.key === 'termin-1' ? 'DP' : 'PROGRESS' : 'PROGRESS'
        draft.lines = [{ id: 'line-1', description: plan ? `${plan.label} ${project.name}` : '', quantity: '1', unit: 'termin', unit_price: plan?.amount ?? 0, discount_percent: '0' }]
      }
      setActive(draft)
    } else setActive(null)
    return () => { cancelled = true }
  // A saved record replaces the open draft without being fetched again.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, project.id, project.name, route.document, route.type])

  const openReceipt = useCallback((prefill: ReceiptPrefill = {}) => { receiptPrefill.current = prefill; go({ type: 'receipt' }) }, [go])
  useEffect(() => {
    if (recentPayment?.projectId !== project.id) return
    openReceipt(recentPayment)
    onDismissRecentPayment?.()
  }, [onDismissRecentPayment, openReceipt, project.id, recentPayment])

  /** One write at a time. When the outcome is uncertain, the same command is offered again. */
  const run = async <T,>(work: () => Promise<T>, done: (value: T) => void | Promise<void>): Promise<boolean> => {
    if (inFlight.current) return false
    inFlight.current = true
    setBusy(true)
    setError('')
    setRetry(null)
    let result: T
    try { result = await work() }
    catch (reason) {
      const flags = failure(reason)
      const message = flags.uncertain ? `Belum pasti tersimpan. ${flags.message}` : flags.message
      if (flags.stale) await load()
      setError(message)
      notify(message, 'error')
      if (flags.uncertain && flags.retryable) setRetry(() => () => run(work, done))
      inFlight.current = false
      setBusy(false)
      return false
    }
    inFlight.current = false
    try { await done(result) } finally { setBusy(false) }
    return true
  }
  const submit = (command: ProjectDocumentCommand<ProjectDocumentRecord>) => () => command.submit(session)

  const saveDocument = async (draft: ProjectDocumentDraft, issue: boolean) => {
    if (retry) { await retry(); return }
    const record = active && 'status' in active ? active : null
    const command = record ? api.updateDocument(record.id, draft, record.lock_version) : api.createDocument(draft)
    await run(submit(command), async (saved) => {
      if (!issue) { notify('Draf tersimpan.'); await load(); list(); return }
      setActive(saved)
      go({ document: saved.id })
      await issueNow(saved)
    })
  }
  const issueNow = (document: ProjectDocumentRecord) => run(submit(api.issueDocument(document.id, document.lock_version)), async (issued) => {
    notify(`${TYPE[issued.type]} terbit.`)
    setActive(issued)
    go({ document: issued.id })
    await load()
  })
  const confirmIssue = (document: ProjectDocumentRecord) => setConfirmation({
    title: `Terbitkan ${TYPE[document.type]}?`, description: `${IDR.format(document.totals.total)}. Setelah terbit tidak bisa diedit.`,
    confirmLabel: 'Terbitkan', busyLabel: 'Menerbitkan…', icon: <Check size={21} aria-hidden="true" />,
    onConfirm: async () => { await issueNow(document) },
  })
  const revise = (document: ProjectDocumentRecord) => run(submit(api.reviseDocument(document.id, document.lock_version)), async (revision) => {
    setActive(revision)
    go({ document: revision.id })
    await load()
  })
  const cancelDocument = (document: ProjectDocumentRecord) => setReason({
    title: `Batalkan ${document.number}?`, confirm: 'Batalkan',
    run: (note) => run(submit(api.voidDocument(document.id, note, document.lock_version)), async () => { notify('Dokumen dibatalkan.'); await load(); list() }),
  })
  const discard = (document: ProjectDocumentRecord) => setConfirmation({
    title: `Hapus draf ${TYPE[document.type]}?`, description: IDR.format(document.totals.total), confirmLabel: 'Hapus',
    onConfirm: async () => { await run(submit(api.voidDocument(document.id, 'Draf dihapus', document.lock_version)), async () => { notify('Draf dihapus.'); await load(); list() }) },
  })
  const downloadDocument = (document: ProjectDocumentRecord) => run(() => api.downloadDocument(document.id), (blob) => saveFile(blob, document.number ?? `${TYPE[document.type]} draf`))
  const downloadQuotation = (item: ProjectQuotation) => run(() => quotationApi.download(item), (blob) => saveFile(blob, item.official_number ?? `Quotation ${project.name} v${item.version}`))

  const saveQuotation = async (values: ProjectQuotationValues) => {
    if (!editor) return
    const signature = JSON.stringify(values)
    if (editor.mode === 'create' && retry && pendingCreate.current?.signature !== signature) {
      setError('Quotation tadi belum pasti tersimpan. Tutup lalu muat ulang dulu.')
      return
    }
    if (pendingCreate.current?.signature !== signature) pendingCreate.current = { signature, key: crypto.randomUUID().replaceAll('-', '') }
    const { key } = pendingCreate.current!
    await run(() => editor.mode === 'create' ? quotationApi.create(project.id, values, session, key)
      : editor.mode === 'edit' ? quotationApi.saveDraft(editor.source!, values, session)
        : quotationApi.revise(editor.source!, values, session), async () => {
      pendingCreate.current = null
      setEditor(null)
      notify('Quotation tersimpan.')
      await load()
    })
  }
  const markSent = (item: ProjectQuotation) => run(() => quotationApi.transition(item, 'sent', '', session), async () => { notify('Quotation terkirim.'); await load() })
  const reject = (item: ProjectQuotation) => setReason({
    title: 'Quotation ditolak?', confirm: 'Tandai ditolak',
    run: (note) => run(() => quotationApi.transition(item, 'rejected', note, session), async () => { notify('Quotation ditolak.'); await load() }),
  })
  const order = documents.find((item) => item.type === 'sales_order' && item.status === 'issued') ?? documents.find((item) => item.type === 'sales_order' && item.status === 'draft') ?? null
  const deal = (percent: number, installments: number) => {
    const item = dealing
    if (!item) return
    if (order?.status !== 'draft') { setError('Sales Order project ini sudah terbit.'); return }
    void run(async () => {
      const result = await quotationApi.deal(item, { sales_order_id: order.id, sales_order_version: order.lock_version, dp_percent: percent, remaining_installments: installments }, session)
      // The order repeats what was just agreed, so it is issued right away. If that fails it stays a draft with its own button.
      try {
        const prepared = await api.getDocument(result.sales_order_id)
        await api.issueDocument(prepared.id, prepared.lock_version).submit(session)
        return true
      } catch { return false }
    }, async (issued) => {
      setDealing(null)
      notify(issued ? 'Deal. Sales Order terbit, invoice DP siap.' : 'Deal. Sales Order belum terbit, terbitkan dari daftar.', issued ? 'success' : 'error')
      await load()
    })
  }

  const accepted = acceptedQuotation(quotations)
  const contract = summary?.contract_total ?? null
  const agreed = dealValue(summary, quotations)
  const planned = plannedInvoices(agreed, documents, accepted?.installment_schedule ?? [])
  const residual = contract === null ? null : contract - documents.filter((item) => item.type === 'invoice' && item.status === 'issued').reduce((sum, item) => sum + item.totals.total, 0)
  const agreement: PreviewAgreement | undefined = order?.status === 'issued' ? {
    order,
    depositPercent: Number(accepted?.accepted_snapshot?.deposit_percent ?? accepted?.deposit_percent) || undefined,
    validDays: accepted?.valid_until && accepted.issued_at ? Math.round((Date.parse(accepted.valid_until) - Date.parse(new Date(accepted.issued_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' }))) / 86_400_000) : undefined,
  } : undefined
  const payments = new Map(summary?.invoices.map((item) => [item.invoice_id, item]))
  const dealIds = new Set([accepted?.sales_order_id, accepted?.dp_invoice_id])
  const createInvoice = (plan?: PlannedInvoice) => { invoicePlan.current = plan ?? null; go({ type: 'invoice' }) }
  const alert = (error || loadError) && <div role="alert" className="qi-alert"><span>{error || loadError}</span>{retry ? <button type="button" className="secondary-button" disabled={busy} onClick={() => void retry()}>Coba lagi</button> : <button type="button" className="qi-icon" aria-label="Muat ulang" title="Muat ulang" disabled={busy || loading} onClick={() => { setError(''); void load() }}><RefreshCw size={16} /></button>}</div>
  const dialogs = <>
    {confirmation && <DeleteConfirmationDialog confirmation={confirmation} onClose={() => setConfirmation(null)} />}
    {reason && <ReasonDialog {...reason} busy={busy} onClose={() => setReason(null)} />}
    {dealing && <QuotationDealDialog item={dealing} busy={busy} error={error} onClose={() => { setDealing(null); setError('') }} onConfirm={deal} />}
  </>

  if (editor) return <section className="qi" aria-label="Quotation"><QuotationEditor project={project} mode={editor.mode} source={editor.source} busy={busy} saveError={error} onSave={(values) => void saveQuotation(values)} onClose={() => { setEditor(null); setError(''); if (retry) { setRetry(null); void load() } }} /></section>

  if (viewing) {
    const sheet = quotationSheet(project, quotationValues(project, viewing), viewing)
    return <section className="qi" aria-label="Quotation">
      <Viewer title={viewing.official_number ?? `Quotation v${viewing.version}`} status={QUOTATION_STATUS[viewing.status]} onClose={() => setViewing(null)}>
        <button type="button" className="secondary-button" disabled={busy} onClick={() => void downloadQuotation(viewing)}><Download size={16} /> PDF</button>
      </Viewer>
      {alert}
      <div className="qi-sheet"><ProjectDocumentPreview project={sheet.project} document={sheet.document} title="Quotation" status={viewing.status === 'draft' ? 'draft' : 'issued'} /></div>
    </section>
  }

  if (active) {
    const record = 'status' in active ? active : null
    const invoiceNumber = documents.find((item) => item.id === active.applies_to_invoice_id)?.number ?? undefined
    if (!record || record.status === 'draft') return <section className="qi" aria-label={TYPE[active.type]}>
      <ProjectDocumentComposer project={project} document={active} writesEnabled={writable} saving={busy} saveError={error} receiptOptions={receiptOptions} residual={residual} invoiceNumber={invoiceNumber} agreement={agreement}
        onSave={(draft, issue) => void saveDocument(draft, issue)} onClose={list} onDiscard={record && !dealIds.has(record.id) && record.type !== 'sales_order' ? () => discard(record) : undefined}
        onRecordPayment={onRecordPayment ? () => { const invoice = summary?.invoices.find((item) => item.invoice_id === active.applies_to_invoice_id); list(); onRecordPayment(invoice) } : undefined} />
      {dialogs}
    </section>
    const payment = payments.get(record.id)
    return <section className="qi" aria-label={TYPE[record.type]}>
      <Viewer title={record.number ?? TYPE[record.type]} status={documentStatus(record, payment)} onClose={list}>
        {writable && record.status === 'issued' && record.type !== 'sales_order' && <IconAction label={`Batalkan ${record.number}`} danger disabled={busy} onClick={() => cancelDocument(record)}><Ban size={18} /></IconAction>}
        {writable && record.status === 'issued' && record.type !== 'receipt' && <IconAction label={`Revisi ${record.number}`} disabled={busy} onClick={() => void revise(record)}><RotateCcw size={18} /></IconAction>}
        <button type="button" className="secondary-button" disabled={busy} onClick={() => void downloadDocument(record)}><Download size={16} /> PDF</button>
        {payment && payment.outstanding > 0 && record.status === 'issued' && onRecordPayment && <button type="button" className="primary-button" onClick={() => onRecordPayment(payment)}>Catat bayar</button>}
      </Viewer>
      {alert}
      <div className="qi-sheet"><ProjectDocumentPreview project={project} document={record} invoiceNumber={invoiceNumber} agreement={agreement} /></div>
      {dialogs}
    </section>
  }

  if (!loaded || (loading && (route.document || route.type))) return <section className="qi" aria-label="Quotation dan Invoice" aria-busy="true"><div className="qi-loading" role="status">Memuat…</div></section>

  const openQuotations = quotations.filter((item) => item.status === 'draft' || item.status === 'sent' || item.status === 'accepted')
  const invoices = documents.filter((item) => item.type === 'invoice' && (item.status === 'draft' || item.status === 'issued')).sort((left, right) => left.created_at.localeCompare(right.created_at))
  const receipts = documents.filter((item) => item.type === 'receipt' && (item.status === 'draft' || item.status === 'issued')).sort((left, right) => left.created_at.localeCompare(right.created_at))
  const pastQuotations = quotations.filter((item) => !openQuotations.includes(item))
  const pastDocuments = documents.filter((item) => item.status === 'void' || item.status === 'superseded')
  const showOrder = order && (order.status === 'issued' || accepted || (quotations.length === 0 && order.totals.total > 0)) ? order : null
  const orderReady = contract !== null
  const unpaid = summary?.invoices.find((item) => item.outstanding > 0)
  const looseIncome = !summary?.local_review_needed && unpaid ? summary?.unapplied_total ?? 0 : 0

  // Exactly one highlighted button on the page: the step that comes next.
  const next = !openQuotations.length && !orderReady ? 'quotation'
    : openQuotations.find((item) => item.status !== 'accepted' && !accepted)?.id
      ?? (showOrder?.status === 'draft' ? showOrder.id : null)
      ?? receipts.find((item) => item.status === 'draft')?.id
      ?? invoices.find((item) => item.status === 'draft' || (payments.get(item.id)?.outstanding ?? 0) > 0)?.id
      ?? planned[0]?.key ?? ''
  const step = (id: string) => id === next ? 'primary-button' : 'secondary-button'

  const quotationRow = (item: ProjectQuotation) => {
    const name = item.official_number ?? `Quotation v${item.version}`
    const past = item.status === 'rejected' || item.status === 'revised'
    return <Row key={item.id} title={name} sub={[item.subject, dateLabel(item.sent_at ?? item.created_at)].filter(Boolean).join(' · ')} status={QUOTATION_STATUS[item.status]} amount={item.accepted_snapshot?.amount ?? item.amount} muted={past} onOpen={item.lines?.length ? () => item.status === 'draft' && writable ? setEditor({ mode: 'edit', source: item }) : setViewing(item) : undefined}>
      {item.canva_url && !item.lines?.length && <a className="qi-icon" href={item.canva_url} target="_blank" rel="noreferrer" aria-label={`Buka desain ${name}`} title="Desain"><ExternalLink size={17} /></a>}
      {writable && item.status === 'sent' && <IconAction label={`Tolak ${name}`} danger disabled={busy} onClick={() => reject(item)}><X size={18} /></IconAction>}
      {writable && item.status === 'draft' && <IconAction label={`Edit ${name}`} disabled={busy} onClick={() => setEditor({ mode: 'edit', source: item })}><Pencil size={17} /></IconAction>}
      {writable && item.status === 'sent' && <IconAction label={`Revisi ${name}`} disabled={busy} onClick={() => setEditor({ mode: 'revise', source: item })}><RotateCcw size={17} /></IconAction>}
      {Boolean(item.lines?.length) && <IconAction label={`PDF ${name}`} disabled={busy} onClick={() => void downloadQuotation(item)}><Download size={17} /></IconAction>}
      {writable && item.status === 'draft' && <button type="button" className={step(item.id)} disabled={busy} onClick={() => void markSent(item)}>Sudah dikirim</button>}
      {writable && item.status === 'sent' && Boolean(item.lines?.length) && <button type="button" className={step(item.id)} disabled={busy} onClick={() => { setError(''); setDealing(item) }}>Deal</button>}
    </Row>
  }
  const documentRow = (item: ProjectDocumentRecord) => {
    const payment = payments.get(item.id)
    const name = item.number ?? `${TYPE[item.type]}${item.invoice_kind ? ` ${KIND[item.invoice_kind]}` : ''}`
    const past = item.status === 'void' || item.status === 'superseded'
    const receipted = receipts.filter((receipt) => receipt.applies_to_invoice_id === item.id).reduce((sum, receipt) => sum + receipt.totals.total, 0)
    const sub = item.type === 'invoice'
      ? [item.number && item.invoice_kind ? KIND[item.invoice_kind] : '', payment && payment.paid_total > 0 && payment.outstanding > 0 ? `Sisa ${IDR.format(payment.outstanding)}` : item.due_date && payment?.outstanding !== 0 ? `Tempo ${dateLabel(item.due_date)}` : dateLabel(item.issue_date)]
      : item.type === 'receipt' ? [documents.find((entry) => entry.id === item.applies_to_invoice_id)?.number, dateLabel(item.issue_date)] : [dateLabel(item.issue_date)]
    const canIssue = writable && item.status === 'draft' && (item.type !== 'invoice' || orderReady)
    return <Row key={item.id} title={name} sub={sub.filter(Boolean).join(' · ')} status={documentStatus(item, payment)} amount={item.totals.total} muted={past} onOpen={() => go({ document: item.id })}>
      {writable && item.status === 'draft' && <IconAction label={`Edit ${name}`} disabled={busy} onClick={() => go({ document: item.id })}><Pencil size={17} /></IconAction>}
      <IconAction label={`PDF ${name}`} disabled={busy} onClick={() => void downloadDocument(item)}><Download size={17} /></IconAction>
      {canIssue && <button type="button" className={step(item.id)} disabled={busy} onClick={() => confirmIssue(item)}>Terbitkan</button>}
      {writable && item.type === 'invoice' && payment && payment.paid_total > receipted && <button type="button" className={payment.outstanding > 0 ? 'secondary-button' : step(item.id)} onClick={() => openReceipt({ invoiceId: item.id })}>Kuitansi</button>}
      {payment && payment.outstanding > 0 && onRecordPayment && <button type="button" className={step(item.id)} onClick={() => onRecordPayment(payment)}>Catat bayar</button>}
    </Row>
  }

  const paid = summary?.paid_total ?? 0
  const share = agreed ? Math.min(100, paid / agreed * 100) : 0
  return <section className="qi" aria-label="Quotation dan Invoice" aria-busy={loading || busy}>
    {alert}
    {summary?.local_review_needed && <div role="alert" className="qi-alert"><span>Ada pembayaran yang belum cocok. Cek kuitansinya.</span></div>}
    {agreed !== null && summary && <section className="qi-money" aria-label="Ringkasan pembayaran">
      <dl>
        <div><dt>Nilai deal</dt><dd>{IDR.format(agreed)}</dd></div>
        <div><dt>Ditagih</dt><dd>{IDR.format(summary.invoiced_total)}</dd></div>
        <div className="is-paid"><dt>Dibayar</dt><dd>{IDR.format(paid)}</dd></div>
        <div className="is-left"><dt>{paid > agreed ? 'Lebih bayar' : 'Sisa'}</dt><dd>{IDR.format(Math.abs(agreed - paid))}</dd></div>
      </dl>
      <div className="qi-bar" role="progressbar" aria-label="Dibayar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share)}><i style={{ width: `${Math.min(100, summary.invoiced_total / agreed * 100)}%` }} /><b style={{ width: `${share}%` }} /></div>
    </section>}
    {looseIncome > 0 && writable && <div className="qi-notice"><Link2 size={18} aria-hidden="true" /><span><strong>{IDR.format(looseIncome)}</strong> belum terhubung ke invoice</span><button type="button" className="secondary-button" onClick={() => openReceipt({ invoiceId: unpaid!.invoice_id })}>Hubungkan</button></div>}

    <Section title="Quotation" action={writable && openQuotations.length === 0 && order?.status !== 'issued' ? <button type="button" className={step('quotation')} disabled={busy} onClick={() => setEditor({ mode: 'create', source: null })}><Plus size={16} /> Buat quotation</button> : null}>
      {openQuotations.map(quotationRow)}
    </Section>
    {showOrder && <Section title="Sales Order">{documentRow(showOrder)}</Section>}
    {(orderReady || invoices.length > 0) && <Section title="Invoice" action={writable && orderReady && planned.length > 0 ? <button type="button" className="secondary-button" disabled={busy} onClick={() => createInvoice()}><Plus size={16} /> Buat invoice</button> : null}>
      {invoices.map(documentRow)}
      {planned.map((plan, index) => <Row key={plan.key} title={plan.label} status={['Belum ditagih', 'neutral']} amount={plan.amount} muted>
        {writable && orderReady && index === 0 && <button type="button" className={step(plan.key)} aria-label={`Tagih ${plan.label}`} disabled={busy} onClick={() => createInvoice(plan)}>Tagih</button>}
      </Row>)}
    </Section>}
    {(orderReady || receipts.length > 0) && <Section title="Kuitansi" action={writable && (summary?.unapplied_total ?? 0) > 0 ? <button type="button" className="secondary-button" disabled={busy} onClick={() => openReceipt()}><Plus size={16} /> Buat kuitansi</button> : null}>
      {receipts.map(documentRow)}
    </Section>}
    {pastQuotations.length + pastDocuments.length > 0 && <section className="qi-history">
      <button type="button" className="qi-text-button" aria-expanded={historyOpen} onClick={() => setHistoryOpen(!historyOpen)}><ChevronDown size={16} /> Riwayat ({pastQuotations.length + pastDocuments.length})</button>
      {historyOpen && <ul className="qi-list">{pastQuotations.map(quotationRow)}{pastDocuments.map(documentRow)}</ul>}
    </section>}
    {dialogs}
  </section>
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  const empty = Array.isArray(children) && children.flat().filter(Boolean).length === 0
  return <section className="qi-section" aria-label={title}>
    <header><h3>{title}</h3>{action}</header>
    {empty ? <p className="qi-none">Belum ada</p> : <ul className="qi-list">{children}</ul>}
  </section>
}

function Viewer({ title, status, onClose, children }: { title: string; status: [string, Tone]; onClose: () => void; children: ReactNode }) {
  return <header className="qi-viewer-head">
    <button type="button" className="qi-icon" aria-label="Kembali" title="Kembali" onClick={onClose}><ArrowLeft size={20} /></button>
    <h2>{title}</h2><span className={`qi-pill is-${status[1]}`}>{status[0]}</span>
    <div>{children}</div>
  </header>
}

function ReasonDialog({ title, confirm, run, busy, onClose }: { title: string; confirm: string; run: (note: string) => Promise<boolean>; busy: boolean; onClose: () => void }) {
  const dialog = useModalDialog(onClose, true, !busy)
  const [note, setNote] = useState('')
  return <ModalLayer><section ref={dialog.dialogRef} onKeyDown={dialog.onKeyDown} className="modal-card qi-dialog" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
    <header><div><h2>{title}</h2></div><button type="button" className="icon-button" aria-label="Tutup" disabled={busy} onClick={onClose}><X size={19} /></button></header>
    <div className="qi-dialog-body"><label className="qi-field"><span>Alasan</span><textarea aria-label="Alasan" rows={3} value={note} autoFocus onChange={(event) => setNote(event.target.value)} /></label></div>
    <footer className="modal-actions"><button type="button" className="secondary-button" disabled={busy} onClick={onClose}>Kembali</button><button type="button" className="danger-button" disabled={busy || !note.trim()} onClick={async () => { await run(note.trim()); onClose() }}>{busy ? 'Memproses…' : confirm}</button></footer>
  </section></ModalLayer>
}

export type { ProjectDocumentsWorkspaceProps }
