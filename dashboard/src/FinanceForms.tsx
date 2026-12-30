import ModalLayer from './ModalLayer'
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ArrowDownLeft, ArrowUpRight, Check, Eye, Paperclip, RefreshCw, Trash2, X } from 'lucide-react'

import {
  OFFICE_CATEGORIES,
  WALLET_COMPANIES,
  WALLETS,
  type CompanyId,
  type DebtInput,
  type FinanceDebt,
  type FinanceProject,
  type FinanceTransaction,
  type OfficeCategory,
  type ProjectInput,
  type TransactionDirection,
  type TransactionFormInput,
  type TransactionScope,
  type WalletId,
} from './financeWorkspace'
import AmountInput from './RupiahAmountInput'
import DeleteConfirmationDialog from './DeleteConfirmationDialog'
import { visibleProjectStatus } from './projectStatus'
import { CANONICAL_WALLETS, OFFICE_WRITE_CATEGORIES, PROJECT_CURRENT_INCOME_CATEGORIES, PROJECT_LOCAL_EXPENSE_CATEGORIES, canonicalCompaniesForWallet, canonicalPair } from './transactionMappings'
import { jakartaToday } from './transactionApi'
import { compressEvidenceImage } from './evidenceImage'
import { useNotification } from './Notifications'
import { useRouteActivity } from './RouteActivity'
import { projectTransactionEvidenceKey, type ProjectEvidenceApi, type ProjectTransactionEvidence } from './projectEvidenceApi'
import type { ProjectDocumentSession } from './projectDocumentApi'

const today = jakartaToday
const tendonNumber = (category?: string | null) => category?.match(/^Tendon\s+(\d+)$/i)?.[1] ?? ''

export function Modal({ title, copy, context, onClose, children, busy = false }: { title: string; copy?: string; context?: ReactNode; onClose: () => void; children: ReactNode; busy?: boolean }) {
  const routeActive = useRouteActivity()
  const modalRef = useRef<HTMLElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = () => { if (!busy) onClose() }
  const routeActiveRef = useRef(routeActive)
  routeActiveRef.current = routeActive
  useEffect(() => {
    if (!routeActive) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const modal = modalRef.current
    const focusable = () => [...(modal?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])') ?? [])]
    window.requestAnimationFrame(() => { if (!modal?.contains(document.activeElement)) focusable()[0]?.focus() })
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); onCloseRef.current() }
      if (event.key !== 'Tab') return
      const items = focusable()
      if (!items.length) return
      const first = items[0]
      const last = items.at(-1)!
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('keydown', handleKey)
      if (routeActiveRef.current) previous?.focus()
    }
  }, [routeActive])
  return <ModalLayer className="finance-modal-backdrop" onMouseDown={(event) => { if (event.currentTarget === event.target) onCloseRef.current() }}>
    <section ref={modalRef} className="finance-modal" role="dialog" aria-modal="true" aria-busy={busy || undefined} aria-labelledby="finance-modal-title">
      <header><div><h2 id="finance-modal-title">{title}</h2>{copy && <p>{copy}</p>}{context}</div><button type="button" className="icon-button" disabled={busy} onClick={() => onCloseRef.current()} aria-label="Tutup"><X size={20} /></button></header>
      {children}
    </section>
  </ModalLayer>
}

function ErrorNote({ error }: { error: string }) {
  return error ? <p className="form-error" role="alert">{error}</p> : null
}

export function ProjectForm({ project, onSave, onClose }: { project?: FinanceProject; onSave: (input: ProjectInput) => void; onClose: () => void }) {
  const submitting = useRef(false)
  const [name, setName] = useState(project?.name ?? '')
  const [company, setCompany] = useState<CompanyId>(project?.company ?? 'Holla')
  const [wallet, setWallet] = useState<WalletId>(project?.wallet ?? 'CV HB')
  const [started, setStarted] = useState(project?.started_on ?? today())
  const [client, setClient] = useState(project?.client ?? '')
  const [value, setValue] = useState<number | null>(project?.contract_value ?? null)
  const [notes, setNotes] = useState(project?.notes ?? '')
  const [error, setError] = useState('')
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (submitting.current) return
    submitting.current = true
    try { onSave({ name, company, status: project?.status ?? 'active', started_on: started, completed_on: project?.completed_on ?? null, client, contract_value: value, notes }); onClose() } catch (reason) { submitting.current = false; setError(reason instanceof Error ? reason.message : 'Data belum bisa disimpan.') }
  }
  const changeWallet = (nextWallet: WalletId) => {
    setWallet(nextWallet)
    setCompany(WALLET_COMPANIES[nextWallet][0])
  }
  return <Modal title={project ? 'Ubah Project' : 'Tambah Project'} copy="Pilih dompet dulu, lalu unit usahanya. Project langsung aktif." onClose={onClose}>
    <form className="finance-form" onSubmit={submit}>
      <div className="form-grid"><label className="wide"><span>Nama Project *</span><input autoFocus required value={name} onChange={(event) => setName(event.target.value)} /></label>
        <label><span>Dompet *</span><select value={wallet} onChange={(event) => changeWallet(event.target.value as WalletId)}>{WALLETS.map((item) => <option key={item}>{item}</option>)}</select></label>
        <label><span>Unit usaha *</span><select value={company} onChange={(event) => setCompany(event.target.value as CompanyId)}>{WALLET_COMPANIES[wallet].map((item) => <option key={item}>{item}</option>)}</select></label>
        <label><span>Tanggal mulai *</span><input type="date" required value={started} onChange={(event) => setStarted(event.target.value)} /></label>
        <label><span>Klien</span><input value={client} onChange={(event) => setClient(event.target.value)} /></label>
        <AmountInput label="Nilai kontrak" required={false} value={value} onChange={setValue} />
        <label className="wide"><span>Catatan</span><textarea rows={3} value={notes} onChange={(event) => setNotes(event.target.value)} /></label></div>
      <ErrorNote error={error} /><footer><button type="button" className="secondary-button" onClick={onClose}>Batal</button><button className="primary-button">{project ? 'Simpan perubahan' : 'Tambah Project'}</button></footer>
    </form>
  </Modal>
}

export function TransactionForm({ projects, transaction, initialScope = 'project', initialDirection = 'expense', initialAmount, initialNotes, initialPaymentInvoiceId, lockedProjectId, onSave, onClose, liveWrite = false, canonicalProjectContext = false, currentDate, evidenceApi, evidenceSession }: { projects: FinanceProject[]; transaction?: FinanceTransaction; initialScope?: TransactionScope; initialDirection?: TransactionDirection; initialAmount?: number; initialNotes?: string; initialPaymentInvoiceId?: string; lockedProjectId?: string; onSave: (input: TransactionFormInput) => void | string | undefined | Promise<void | string | undefined>; onClose: () => void; liveWrite?: boolean; canonicalProjectContext?: boolean; currentDate?: string; evidenceApi?: ProjectEvidenceApi; evidenceSession?: ProjectDocumentSession }) {
  const submitting = useRef(false)
  const selectable = projects.filter((project) => liveWrite ? visibleProjectStatus(project.status) === 'active' : visibleProjectStatus(project.status) !== 'cancelled')
  const firstProject = selectable[0]
  const lockedProject = projects.find((project) => project.id === lockedProjectId)
  const locked = Boolean(lockedProjectId)
  const canonicalContext = liveWrite || canonicalProjectContext
  const projectCreationUnavailable = canonicalContext && initialScope === 'project' && !locked && !transaction && !firstProject
  const [date, setDate] = useState(transaction?.date ?? currentDate ?? today())
  const [scope] = useState<TransactionScope>(locked ? 'project' : transaction?.scope ?? initialScope)
  const [direction, setDirection] = useState<TransactionDirection>(transaction?.direction ?? initialDirection)
  const [projectId, setProjectId] = useState(lockedProjectId ?? transaction?.project_id ?? firstProject?.id ?? '')
  const [wallet, setWallet] = useState<WalletId>(transaction?.wallet ?? 'CV HB')
  const [writeWallet, setWriteWallet] = useState<string>(CANONICAL_WALLETS[0])
  const [category, setCategory] = useState<OfficeCategory>(transaction?.office_category ?? 'Listrik & utilitas')
  const [writeCategory, setWriteCategory] = useState<string>(transaction
    ? (tendonNumber(transaction.category) ? 'Tendon' : transaction.category ?? '')
    : initialScope === 'office' ? OFFICE_WRITE_CATEGORIES[0] : initialDirection === 'income' ? PROJECT_CURRENT_INCOME_CATEGORIES[0] : PROJECT_LOCAL_EXPENSE_CATEGORIES[0])
  const [tendonSequence, setTendonSequence] = useState(() => tendonNumber(transaction?.category))
  const [amount, setAmount] = useState<number | null>(transaction?.amount ?? initialAmount ?? null)
  const [adminFee, setAdminFee] = useState<number | null>(transaction?.admin_fee ?? 0)
  const [purchasedBy, setPurchasedBy] = useState(transaction?.purchased_by ?? '')
  const [notes, setNotes] = useState(transaction?.notes ?? initialNotes ?? '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [retryOnly, setRetryOnly] = useState(false)
  const [evidence, setEvidence] = useState<ProjectTransactionEvidence | null>(null)
  const [evidenceReady, setEvidenceReady] = useState(!transaction || !evidenceApi)
  const [evidenceBusy, setEvidenceBusy] = useState(false)
  const [evidenceError, setEvidenceError] = useState('')
  const [pendingEvidence, setPendingEvidence] = useState<File | null>(null)
  const [pendingEvidenceError, setPendingEvidenceError] = useState('')
  const notify = useNotification()
  const evidenceSourceKey = transaction ? projectTransactionEvidenceKey(transaction) : null
  const loadEvidence = useCallback(async () => {
    if (!transaction || !evidenceApi || !evidenceSourceKey) { setEvidenceReady(true); return }
    setEvidenceReady(false)
    setEvidenceError('')
    try {
      const rows = await evidenceApi.list(transaction.project_id ?? '')
      setEvidence(rows.find((item) => item.ledger_source_key === evidenceSourceKey) ?? null)
    } catch (reason) {
      setEvidenceError(reason instanceof Error ? reason.message : 'Bukti transaksi belum bisa dimuat.')
      setEvidence(null)
    } finally { setEvidenceReady(true) }
  }, [evidenceApi, evidenceSourceKey, transaction])
  useEffect(() => { void loadEvidence() }, [loadEvidence])
  useEffect(() => { if (scope === 'office') setDirection('expense') }, [scope])
  const openEvidence = async () => {
    if (!evidence || !evidenceApi) return
    setEvidenceBusy(true)
    try {
      const blob = await evidenceApi.download(evidence.id)
      const url = URL.createObjectURL(blob)
      window.open(url, '_blank', 'noopener,noreferrer')
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (reason) { const message = reason instanceof Error ? reason.message : 'Bukti belum bisa dibuka.'; setEvidenceError(message); notify(message, 'error') }
    finally { setEvidenceBusy(false) }
  }
  const changeEvidence = async (file: File | undefined) => {
    if (!file || !evidenceApi || !evidenceSession || !transaction) return
    setEvidenceBusy(true); setEvidenceError('')
    try {
      const compressed = await compressEvidenceImage(file)
      if (evidence) await evidenceApi.replace(evidence, compressed, 'Ganti foto bukti transaksi', evidenceSession)
      else if (evidenceSourceKey) await evidenceApi.upload(transaction.project_id ?? '', evidenceSourceKey, compressed, evidenceSession)
      await loadEvidence()
      notify('Foto bukti tersimpan.', 'success')
    } catch (reason) { const message = reason instanceof Error ? reason.message : 'Foto bukti belum bisa disimpan.'; setEvidenceError(message); notify(message, 'error') }
    finally { setEvidenceBusy(false) }
  }
  const [confirmingEvidenceRemoval, setConfirmingEvidenceRemoval] = useState(false)
  const removeEvidence = async () => {
    if (!evidence || !evidenceApi || !evidenceSession) return
    setEvidenceBusy(true); setEvidenceError('')
    try {
      await evidenceApi.remove(evidence, 'Hapus foto bukti transaksi', evidenceSession)
      await loadEvidence()
      notify('Foto bukti dihapus.', 'success')
    } finally { setEvidenceBusy(false) }
  }
  const choosePendingEvidence = async (file?: File) => {
    if (!file) return
    setPendingEvidenceError('')
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size < 1 || file.size > 5 * 1024 * 1024) {
      setPendingEvidenceError('Foto harus JPEG, PNG, atau WebP, maksimal 5 MB.')
      return
    }
    setEvidenceBusy(true)
    try {
      setPendingEvidence(await compressEvidenceImage(file))
    } catch {
      setPendingEvidenceError('Foto belum bisa diproses. Coba foto lain.')
    } finally { setEvidenceBusy(false) }
  }
  const selected = lockedProject ?? projects.find((project) => project.id === projectId)
  useEffect(() => {
    if (locked || selected || !firstProject) return
    setProjectId(firstProject.id)
  }, [firstProject?.id, locked, selected])
  const projectScoped = locked || scope === 'project'
  const newProjectEvidence = !transaction && projectScoped && Boolean(selected?.id ?? projectId) && Boolean(evidenceApi && evidenceSession && evidenceSession.capabilities.documentWrites)
  const showPurchasedBy = canonicalContext && projectScoped && direction === 'expense' && writeCategory.trim().toLocaleLowerCase('id-ID') === 'bahan'
  const availableWriteCategories = projectScoped
    ? direction === 'income' ? PROJECT_CURRENT_INCOME_CATEGORIES : PROJECT_LOCAL_EXPENSE_CATEGORIES
    : OFFICE_WRITE_CATEGORIES
  useEffect(() => {
    const originalCategory = transaction?.category ?? ''
    const preservingOriginal = Boolean(transaction && direction === transaction.direction && writeCategory === originalCategory)
    if (!preservingOriginal && !availableWriteCategories.some((item) => item === writeCategory)) setWriteCategory(availableWriteCategories[0])
  }, [availableWriteCategories, writeCategory, transaction, direction])
  const projectWritePair = selected?.write_mapping
    ? canonicalPair(selected.write_mapping.wallet, selected.write_mapping.company)
    : undefined
  const officeWritePair = canonicalCompaniesForWallet(writeWallet)[0]
  const writeMappingAvailable = !canonicalContext || Boolean(projectScoped ? projectWritePair : officeWritePair)
  const fail = (reason: unknown) => {
    submitting.current = false
    setBusy(false)
    setRetryOnly(Boolean(reason && typeof reason === 'object' && 'uncertain' in reason && reason.uncertain))
    setError(reason instanceof Error ? reason.message : 'Data belum bisa disimpan.')
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (submitting.current) return
    submitting.current = true
    setBusy(true)
    setError('')
    try {
      if (locked && (!lockedProject || (liveWrite ? visibleProjectStatus(lockedProject.status) !== 'active' : visibleProjectStatus(lockedProject.status) === 'cancelled'))) throw new Error('Project ini tidak bisa dicatat transaksinya.')
      if (!writeMappingAvailable) throw new Error('Pilihan dompet, perusahaan, dan Project belum siap.')
      const pair = projectScoped ? projectWritePair : officeWritePair
      if (projectScoped && direction === 'income' && writeCategory === 'Tendon' && (!/^[1-9]\d{0,2}$/.test(tendonSequence))) throw new Error('Isi nomor Tendon antara 1 dan 999.')
      const result = onSave({
        date,
        direction,
        amount: amount ?? 0,
        admin_fee: adminFee ?? 0,
        ...(canonicalContext ? { purchased_by: showPurchasedBy ? purchasedBy.trim() || undefined : undefined } : {}),
        scope: projectScoped ? 'project' : 'office',
        wallet: canonicalContext ? pair!.wallet : (projectScoped ? selected?.wallet ?? wallet : wallet),
        company: canonicalContext ? pair!.company : (projectScoped ? selected?.company ?? null : null),
        project_id: projectScoped ? selected?.id ?? projectId : null,
        office_category: projectScoped ? null : category,
        ...(canonicalContext && writeCategory ? { category: projectScoped && direction === 'income' && writeCategory === 'Tendon' ? `Tendon ${tendonSequence}` : writeCategory } : {}),
        ...(!liveWrite && projectScoped ? { contract_payment: direction === 'income' ? { ...transaction?.contract_payment, invoice_id: transaction?.contract_payment?.invoice_id ?? initialPaymentInvoiceId ?? null } : null } : {}),
        notes,
      })
      Promise.resolve(result).then(async (transactionId) => {
        if (pendingEvidence && transactionId && evidenceApi && evidenceSession && projectScoped && selected?.id) {
          try {
            const key = liveWrite ? `canonical:${transactionId.toLowerCase()}` : transactionId
            await evidenceApi.upload(selected.id, key, pendingEvidence, evidenceSession)
            notify('Foto bukti tersimpan.', 'success')
          } catch (reason) {
            notify(`Transaksi sudah tersimpan, tetapi foto bukti gagal diunggah${reason instanceof Error ? `: ${reason.message}` : '.'} Tambahkan foto lewat daftar transaksi; jangan catat ulang transaksi.`, 'error', { persistent: true, source: 'transaction-evidence-upload' })
          }
        }
        onClose()
      }).catch(fail)
    } catch (reason) { fail(reason) }
  }
  const title = transaction ? 'Ubah transaksi' : scope === 'office' ? 'Catat biaya kantor' : 'Tambah transaksi'
  const clientDetails = lockedProject ? [lockedProject.client, ...(liveWrite ? [lockedProject.client_company] : [])].filter((value, index, values) => value?.trim() && values.findIndex((item) => item?.trim().toLocaleLowerCase('id-ID') === value.trim().toLocaleLowerCase('id-ID')) === index).join(' · ') : ''
  const projectContext = lockedProject && <div className="transaction-project-context"><strong>{lockedProject.name}</strong>{clientDetails && <span>Klien: {clientDetails}</span>}</div>
  return <Modal title={title} context={projectContext} onClose={() => { if (!submitting.current) onClose() }} busy={busy}>
    <form className="finance-form" onSubmit={submit}>
      <fieldset disabled={busy || retryOnly} style={{ border: 0, margin: 0, padding: 0 }}>
      <fieldset className="transaction-direction"><legend>Jenis transaksi</legend><div className="transaction-direction-options">
        <label className={`transaction-direction-option expense${direction === 'expense' ? ' selected' : ''}`}><input type="radio" name="transaction-direction" value="expense" checked={direction === 'expense'} onChange={() => setDirection('expense')} /><ArrowUpRight size={19} aria-hidden="true" /><span>Pengeluaran</span>{direction === 'expense' && <Check size={17} aria-hidden="true" />}</label>
        <label className={`transaction-direction-option income${direction === 'income' ? ' selected' : ''}`}><input type="radio" name="transaction-direction" value="income" checked={direction === 'income'} disabled={!locked && scope === 'office'} onChange={() => setDirection('income')} /><ArrowDownLeft size={19} aria-hidden="true" /><span>Pemasukan</span>{direction === 'income' && <Check size={17} aria-hidden="true" />}</label>
      </div></fieldset>
      <div className="form-grid"><label><span>Tanggal *</span><input type="date" required value={date} onChange={(event) => setDate(event.target.value)} /></label>
        {projectScoped ? !locked && <label className="wide"><span>Project *</span><select value={projectId} onChange={(event) => setProjectId(event.target.value)}>{selectable.map((project) => <option value={project.id} key={project.id}>{project.name} · {project.company}</option>)}</select></label> : liveWrite ? <label className="wide"><span>Dibayar dari *</span><select aria-label="Dibayar dari *" value={writeWallet} onChange={(event) => setWriteWallet(event.target.value)}>{CANONICAL_WALLETS.map((item) => <option key={item}>{item}</option>)}</select><small>Pilih dompet yang dipakai membayar.</small></label> : <><label><span>Dompet *</span><select value={wallet} onChange={(event) => setWallet(event.target.value as WalletId)}>{WALLETS.map((item) => <option key={item}>{item}</option>)}</select></label><label><span>Kategori *</span><select value={category} onChange={(event) => setCategory(event.target.value as OfficeCategory)}>{OFFICE_CATEGORIES.map((item) => <option key={item}>{item}</option>)}</select></label></>}
        {canonicalContext && <label className="transaction-category"><span>Kategori *</span><select value={writeCategory} onChange={(event) => setWriteCategory(event.target.value)}>{transaction && !writeCategory && <option value="">Tidak tercatat</option>}{writeCategory && !availableWriteCategories.some((item) => item === writeCategory) && <option value={writeCategory}>{writeCategory}</option>}{availableWriteCategories.map((item) => <option key={item}>{item}</option>)}</select></label>}
        {!liveWrite && transaction?.contract_payment?.invoice_id && direction !== 'income' && <p className="wide form-guidance">Kalau disimpan, pembayaran ini lepas dari invoicenya.</p>}
        {projectScoped && direction === 'income' && writeCategory === 'Tendon' && <label><span>Tendon ke- *</span><input type="number" min="1" max="999" step="1" required value={tendonSequence} onChange={(event) => setTendonSequence(event.target.value)} /></label>}
        {showPurchasedBy && <label className="wide"><span>Dibeli oleh</span><input maxLength={100} value={purchasedBy} onChange={(event) => setPurchasedBy(event.target.value)} /></label>}
        <AmountInput label="Jumlah" value={amount} onChange={setAmount} />
        <AmountInput label="Biaya Admin" required={false} value={adminFee} onChange={setAdminFee} />
        {newProjectEvidence && <div className="wide transaction-evidence-pending"><span className="transaction-evidence-label">Foto bukti transaksi (opsional)</span>
          {pendingEvidence ? <div className="transaction-evidence-current"><span className="transaction-evidence-file"><Paperclip size={15} aria-hidden="true" /><span className="transaction-evidence-filename">{pendingEvidence.name}</span><small>{Math.max(1, Math.round(pendingEvidence.size / 1024))} KB</small></span><button type="button" className="secondary-button" disabled={evidenceBusy || busy} onClick={() => setPendingEvidence(null)}>Hapus pilihan</button></div> : <label className="transaction-evidence-picker"><input className="transaction-evidence-input" type="file" aria-label="Pilih foto bukti transaksi" accept="image/jpeg,image/png,image/webp" disabled={evidenceBusy || busy} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; void choosePendingEvidence(file) }} /><span className="transaction-evidence-picker-icon" aria-hidden="true"><Paperclip size={18} /></span><span className="transaction-evidence-picker-copy"><strong>{evidenceBusy ? 'Memproses foto…' : 'Pilih foto bukti'}</strong><small>JPG, PNG, atau WebP · maks. 5 MB</small></span><span className="transaction-evidence-picker-action" aria-hidden="true">Pilih foto</span></label>}
          {pendingEvidenceError && <p className="form-error" role="alert">{pendingEvidenceError}</p>}
        </div>}
        <label className="wide"><span>Keterangan *</span><textarea rows={3} required maxLength={liveWrite ? ((locked || scope === 'project') ? 200 : 150) : undefined} value={notes} onChange={(event) => setNotes(event.target.value)} /></label></div>
      </fieldset>
      {transaction && evidenceApi && transaction.project_id && <section className="transaction-evidence-editor" aria-label="Foto bukti transaksi">
        <header><strong>Foto bukti transaksi</strong><span>Satu foto per transaksi, hanya admin yang bisa lihat</span></header>
        {!evidenceReady ? <p role="status">Memuat foto bukti…</p> : evidence ? <div className="transaction-evidence-current"><button type="button" className="secondary-button" disabled={evidenceBusy} onClick={() => void openEvidence()}><Eye size={14} /> Lihat foto</button><label className="secondary-button"><RefreshCw size={14} /> Ganti foto<input className="transaction-evidence-input" type="file" aria-label="Ganti foto bukti transaksi" accept="image/jpeg,image/png,image/webp" disabled={evidenceBusy} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; void changeEvidence(file) }} /></label><button type="button" className="danger-button" disabled={evidenceBusy} onClick={() => setConfirmingEvidenceRemoval(true)}><Trash2 size={14} /> Hapus foto</button></div> : <label className="secondary-button"><Paperclip size={14} /> Tambah foto<input className="transaction-evidence-input" type="file" aria-label="Tambah foto bukti transaksi" accept="image/jpeg,image/png,image/webp" disabled={evidenceBusy} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; void changeEvidence(file) }} /></label>}
        {evidenceError && <p className="form-error" role="alert">{evidenceError}</p>}
      </section>}
      {projectCreationUnavailable && <p className="form-guidance" role="status">Belum ada Project aktif. Buat atau aktifkan Project dulu.</p>}
      {!writeMappingAvailable && <p className="form-error" role="status">Pilihan ini belum bisa dipakai mencatat.</p>}
      <ErrorNote error={error} /><footer><button type="button" className="secondary-button" disabled={busy} onClick={onClose}>Batal</button><button className="primary-button" disabled={busy || !writeMappingAvailable}>{busy ? 'Mengecek…' : retryOnly ? 'Coba lagi' : transaction ? 'Simpan perubahan' : 'Tambah Transaksi'}</button></footer>
    </form>
    {confirmingEvidenceRemoval && <DeleteConfirmationDialog confirmation={{ title: 'Hapus foto bukti?', description: 'Foto bukti transaksi ini akan dihapus. Transaksinya tetap tersimpan.', confirmLabel: 'Hapus foto', onConfirm: removeEvidence }} onClose={() => setConfirmingEvidenceRemoval(false)} />}
  </Modal>
}

export function DebtForm({ debt, project, onSave, onClose }: { debt?: FinanceDebt; project?: FinanceProject; onSave: (input: DebtInput) => void; onClose: () => void }) {
  const submitting = useRef(false)
  const [date, setDate] = useState(debt?.date ?? today())
  const [borrower, setBorrower] = useState<WalletId>(debt?.borrower ?? project?.wallet ?? 'TX Bali')
  const [lender, setLender] = useState<WalletId>(debt?.lender ?? 'CV HB')
  const [amount, setAmount] = useState<number | null>(debt?.amount ?? null)
  const [repaid, setRepaid] = useState<number | null>(debt?.repaid ?? 0)
  const [notes, setNotes] = useState(debt?.notes ?? '')
  const [error, setError] = useState('')
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (submitting.current) return
    submitting.current = true
    try { onSave({ date, borrower, lender, amount: amount ?? 0, repaid: repaid ?? 0, project_id: debt?.project_id ?? project?.id ?? null, notes }); onClose() } catch (reason) { submitting.current = false; setError(reason instanceof Error ? reason.message : 'Data belum bisa disimpan.') }
  }
  return <Modal title={debt ? 'Ubah hutang internal' : 'Tambah hutang internal'} copy="Total kas tidak berubah." onClose={onClose}>
    <form className="finance-form" onSubmit={submit}>{project && <div className="wide locked-project-context" aria-label="Project terkait"><small>Project</small><strong>{project.name}</strong></div>}<div className="form-grid"><label><span>Tanggal *</span><input type="date" required value={date} onChange={(event) => setDate(event.target.value)} /></label><label><span>Dompet peminjam *</span><select value={borrower} onChange={(event) => setBorrower(event.target.value as WalletId)}>{WALLETS.map((item) => <option key={item}>{item}</option>)}</select></label><label><span>Pemberi pinjaman *</span><select value={lender} onChange={(event) => setLender(event.target.value as WalletId)}>{WALLETS.map((item) => <option key={item}>{item}</option>)}</select></label><AmountInput label="Jumlah hutang" value={amount} onChange={setAmount} /><AmountInput label="Sudah dibayar" value={repaid} onChange={setRepaid} /><label className="wide"><span>Keterangan *</span><textarea required rows={3} value={notes} onChange={(event) => setNotes(event.target.value)} /></label></div><ErrorNote error={error} /><footer><button type="button" className="secondary-button" onClick={onClose}>Batal</button><button className="primary-button">Simpan hutang</button></footer></form>
  </Modal>
}
