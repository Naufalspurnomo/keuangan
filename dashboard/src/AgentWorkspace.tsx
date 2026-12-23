import ModalLayer from './ModalLayer'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import {
  AlertTriangle, ArrowDown, ArrowUp, Check, ChevronRight, CircleAlert, CircleHelp, Download, Eye, FileSpreadsheet, FileText, History, LoaderCircle,
  MessageSquarePlus, Minus, RotateCcw, Settings2, Square, Trash2, X,
} from 'lucide-react'

import AgentMarkdown from './AgentMarkdown'
import AgentSettings from './AgentSettings'
import { createAgentApi, type AgentApi, type AgentConversation, type AgentFileCard, type AgentFileContent, type AgentPlan, type AgentPlanAction, type AgentRun } from './agentApi'
import { cellLabel, downloadAgentFile, isNumeric, readable } from './agentFiles'
import { useModalDialog } from './CanonicalDebtForms'
import DeleteConfirmationDialog, { type DeleteConfirmation } from './DeleteConfirmationDialog'
import type { FinanceWorkspace } from './financeWorkspace'
import { useNotification } from './Notifications'
import { isWorking, useAgentSession } from './useAgentSession'

const MAX_PROMPT = 4000
const PREVIEW_ROWS = 200
const FORMAT_LABEL = { pdf: 'PDF', xlsx: 'Excel', csv: 'CSV' } as const
const timeLabel = new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' })
const dayKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' })
const dayLabel = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', timeZone: 'Asia/Jakarta' })

function historyGroup(value: string) {
  const days = Math.round((Date.parse(dayKey.format(new Date())) - Date.parse(dayKey.format(new Date(value)))) / 86_400_000)
  return days <= 0 ? 'Hari ini' : days === 1 ? 'Kemarin' : days < 7 ? '7 hari terakhir' : 'Lebih lama'
}

function Conversations({ items, current, open, remove }: { items: AgentConversation[]; current: string | null; open: (id: string) => void; remove: (item: AgentConversation) => void }) {
  if (!items.length) return <p className="agent-muted">Belum ada percakapan.</p>
  const groups = new Map<string, AgentConversation[]>()
  for (const item of items) groups.set(historyGroup(item.updated_at), [...groups.get(historyGroup(item.updated_at)) ?? [], item])
  return <>{[...groups].map(([label, group]) => <section key={label} aria-label={label}><h2>{label}</h2><ul>{group.map((item) => <li key={item.id} className={item.id === current ? 'is-current' : undefined}>
    <button type="button" className="agent-history-open" aria-current={item.id === current ? 'true' : undefined} onClick={() => open(item.id)} title={item.title}><span>{item.title}</span>{label !== 'Hari ini' && label !== 'Kemarin' && <small>{dayLabel.format(new Date(item.updated_at))}</small>}</button>
    <button type="button" className="agent-icon-button" aria-label={`Hapus percakapan ${item.title}`} title="Hapus" onClick={() => remove(item)}><Trash2 size={15} aria-hidden="true" /></button>
  </li>)}</ul></section>)}</>
}

function Steps({ run, working }: { run: AgentRun; working: boolean }) {
  const list = <ol className="agent-steps">{run.steps.map((step, index) => <li key={index} className={step.kind === 'catatan' ? 'is-note' : step.ok === false ? 'is-failed' : undefined}>
    {step.kind !== 'catatan' && (step.ok === false ? <Minus size={14} aria-label="Tidak berhasil" /> : <Check size={14} aria-hidden="true" />)}
    <span>{step.label}{step.detail ? <small>{readable(step.detail)}</small> : null}</span>
  </li>)}</ol>
  if (working) return <div className="agent-progress">
    {run.steps.length > 0 && list}
    {!run.live && <p className="agent-thinking"><LoaderCircle className="agent-spin" size={15} aria-hidden="true" />{run.status === 'executing' ? 'Menyimpan…' : run.steps.length ? 'Melanjutkan…' : 'Memikirkan permintaanmu…'}</p>}
  </div>
  const count = run.steps.filter((step) => step.kind !== 'catatan').length
  return count ? <details className="agent-trace"><summary><ChevronRight size={14} aria-hidden="true" />{count} langkah dikerjakan</summary>{list}</details> : null
}

const ACTION_STATUS: Record<AgentPlanAction['status'], { label: string; tone: string } | null> = {
  menunggu: null,
  berhasil: { label: 'Tersimpan', tone: 'is-success' },
  gagal: { label: 'Gagal', tone: 'is-error' },
  tidak_pasti: { label: 'Belum pasti', tone: 'is-warning' },
  dilewati: { label: 'Dilewati', tone: 'is-muted' },
}
const PLAN_NOTE: Partial<Record<AgentPlan['status'], string>> = {
  dibatalkan: 'Dibatalkan. Tidak ada yang disimpan.',
  diganti: 'Diganti oleh permintaan berikutnya. Tidak ada yang disimpan.',
}

function PlanCard({ plan, actionable, busy, confirm, cancel }: { plan: AgentPlan; actionable: boolean; busy: boolean; confirm: (word?: string) => void; cancel: () => void }) {
  const [word, setWord] = useState('')
  const waiting = plan.status === 'menunggu' && actionable
  const closed = plan.status === 'dibatalkan' || plan.status === 'diganti'
  return <section className={`agent-plan${plan.butuh_hapus ? ' is-destructive' : ''}${closed ? ' is-closed' : ''}`} aria-label={plan.judul}>
    <header><h3>{plan.judul}</h3>{plan.aksi.length > 1 && <span>{plan.aksi.length} aksi</span>}</header>
    <ol>{plan.aksi.map((action, index) => {
      const status = ACTION_STATUS[action.status]
      const running = plan.status === 'disimpan' && action.status === 'menunggu' && plan.aksi.findIndex((item) => item.status === 'menunggu') === index
      return <li key={index}>
        <div className="agent-action-head"><strong>{action.label}</strong>{status && !closed && <span className={`agent-chip ${status.tone}`}>{action.status === 'berhasil' && <Check size={12} aria-hidden="true" />}{status.label}</span>}{running && <LoaderCircle className="agent-spin" size={15} aria-label="Sedang disimpan" />}</div>
        <dl>{action.fields.map(([label, value]) => <div key={label} className={/^(jumlah|nilai|total|pokok)/i.test(label) ? 'is-amount' : undefined}><dt>{label}</dt><dd>{readable(value)}</dd></div>)}{action.nomor && <div><dt>Nomor</dt><dd>{action.nomor}</dd></div>}</dl>
        {!closed && action.warnings.map((warning) => <p key={warning} className="agent-notice is-warning"><AlertTriangle size={16} aria-hidden="true" /><span>{readable(warning)}</span></p>)}
        {action.pesan && <p className="agent-notice is-error"><CircleAlert size={16} aria-hidden="true" /><span>{readable(action.pesan)}</span></p>}
      </li>
    })}</ol>
    {waiting && <form className="agent-plan-actions" onSubmit={(event) => { event.preventDefault(); if (!busy && (!plan.butuh_hapus || word === 'hapus')) confirm(plan.butuh_hapus ? word : undefined) }}>
      {plan.butuh_hapus && <label><span>Ketik <strong>hapus</strong> untuk melanjutkan</span><input value={word} onChange={(event) => setWord(event.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={busy} /></label>}
      <div><button type="button" className="secondary-button" onClick={cancel} disabled={busy}>Batal</button><button type="submit" className={plan.butuh_hapus ? 'danger-button' : 'primary-button'} disabled={busy || (plan.butuh_hapus && word !== 'hapus')}>{busy ? 'Memproses…' : 'Konfirmasi'}</button></div>
    </form>}
    {PLAN_NOTE[plan.status] && <p className="agent-plan-note">{PLAN_NOTE[plan.status]}</p>}
  </section>
}

function FilePreview({ content, busy, download, onClose }: { content: AgentFileContent; busy: boolean; download: () => void; onClose: () => void }) {
  const dialog = useModalDialog(onClose)
  // Portal: the page transition is transformed, which would trap a fixed backdrop inside it.
  return <ModalLayer><section ref={dialog.dialogRef} onKeyDown={dialog.onKeyDown} className="modal-card agent-preview" role="dialog" aria-modal="true" aria-label={content.title} tabIndex={-1}>
    <header><div><h2>{content.title}</h2>{content.subtitle && <p>{readable(content.subtitle)}</p>}</div><button type="button" className="icon-button" aria-label="Tutup pratinjau" onClick={onClose}><X size={19} /></button></header>
    <div className="agent-preview-body" tabIndex={0} role="region" aria-label="Isi file">{content.sections.map((section, index) => <section key={index}>
      {section.title && <h3>{section.title}</h3>}
      {section.kind === 'text' ? <AgentMarkdown text={section.text} /> : <>
        {section.totals && section.totals.length > 0 && <dl className="agent-totals">{section.totals.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{cellLabel(value, 'money')}</dd></div>)}</dl>}
        <div className="agent-table"><table><thead><tr>{section.columns.map((column) => <th key={column.label} className={isNumeric(column.type) ? 'is-number' : undefined}>{column.label}</th>)}</tr></thead>
          <tbody>{section.rows.slice(0, PREVIEW_ROWS).map((row, position) => <tr key={position}>{row.map((value, column) => <td key={column} className={isNumeric(section.columns[column].type) ? 'is-number' : undefined}>{value === 0 && section.columns[column].type === 'money' ? '–' : cellLabel(value, section.columns[column].type)}</td>)}</tr>)}</tbody></table></div>
        {section.rows.length > PREVIEW_ROWS && <p className="agent-muted">Menampilkan {PREVIEW_ROWS} dari {section.rows.length} baris. File lengkapnya ada di unduhan.</p>}
      </>}
    </section>)}</div>
    <footer className="modal-actions"><button type="button" className="secondary-button" onClick={onClose}>Tutup</button><button type="button" className="primary-button" onClick={download} disabled={busy}><Download size={16} aria-hidden="true" />{busy ? 'Menyiapkan…' : `Unduh ${FORMAT_LABEL[content.format]}`}</button></footer>
  </section></ModalLayer>
}

function FileCard({ api, runId, file }: { api: AgentApi; runId: string; file: AgentFileCard }) {
  const [busy, setBusy] = useState<'open' | 'download' | null>(null)
  const [preview, setPreview] = useState<AgentFileContent | null>(null)
  const loaded = useRef<AgentFileContent | null>(null)
  const notify = useNotification()
  const run = async (kind: 'open' | 'download') => {
    if (busy) return
    setBusy(kind)
    try {
      loaded.current ??= await api.file(runId, file.position)
      if (kind === 'open') setPreview(loaded.current)
      else await downloadAgentFile(loaded.current)
    } catch (reason) {
      notify(reason instanceof Error ? reason.message : 'File belum bisa dibuka. Coba lagi.', 'error')
    } finally { setBusy(null) }
  }
  const Icon = file.format === 'pdf' ? FileText : FileSpreadsheet
  return <article className="agent-file">
    <span className="agent-file-icon" data-format={file.format}><Icon size={21} strokeWidth={1.75} aria-hidden="true" /></span>
    <div><strong>{file.title}</strong><small>{[FORMAT_LABEL[file.format], file.rows ? `${file.rows} baris` : '', file.subtitle ? readable(file.subtitle) : ''].filter(Boolean).join(' · ')}</small></div>
    <div className="agent-file-actions">
      <button type="button" className="secondary-button" onClick={() => void run('open')} disabled={busy !== null} aria-label={`Lihat ${file.title}`}><Eye size={16} aria-hidden="true" /><span>Lihat</span></button>
      <button type="button" className="secondary-button" onClick={() => void run('download')} disabled={busy !== null} aria-label={`Unduh ${file.title}`}>{busy === 'download' ? <LoaderCircle className="agent-spin" size={16} aria-hidden="true" /> : <Download size={16} aria-hidden="true" />}<span>Unduh</span></button>
    </div>
    {preview && <FilePreview content={preview} busy={busy === 'download'} download={() => void run('download')} onClose={() => setPreview(null)} />}
  </article>
}

function Turn({ api, run, latest, act }: { api: AgentApi; run: AgentRun; latest: boolean; act: (id: string, action: () => Promise<AgentRun>) => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const working = isWorking(run)
  const perform = async (action: () => Promise<AgentRun>) => {
    setBusy(true)
    try { await act(run.id, action) } finally { setBusy(false) }
  }
  const text = run.answer ?? run.live
  return <article className="agent-turn">
    <div className="agent-said"><p>{run.prompt}</p><time dateTime={run.created_at}>{timeLabel.format(new Date(run.created_at))}</time></div>
    <div className="agent-reply" aria-busy={working}>
      <Steps run={run} working={working} />
      {run.plans.map((plan, index) => <PlanCard key={index} plan={plan} actionable={run.status === 'awaiting'} busy={busy} confirm={(word) => void perform(() => api.confirm(run.id, word))} cancel={() => void perform(() => api.cancel(run.id))} />)}
      {text && <AgentMarkdown text={text} />}
      {run.files.length > 0 && <div className="agent-files">{run.files.map((file) => <FileCard key={file.position} api={api} runId={run.id} file={file} />)}</div>}
      {run.unverified.length > 0 && !working && <p className="agent-notice is-warning"><CircleHelp size={17} aria-hidden="true" /><span>Angka ini tidak ditemukan di data dashboard: <strong>{run.unverified.join(', ')}</strong>. Periksa dulu sebelum dipakai.</span></p>}
      {run.status === 'failed' && <p className="agent-notice is-error" role="alert"><CircleAlert size={17} aria-hidden="true" /><span>{run.error || 'Permintaan ini belum selesai.'}</span></p>}
      {run.status === 'stopped' && <p className="agent-muted">Dihentikan.</p>}
      {latest && (run.status === 'failed' || run.status === 'stopped') && <button type="button" className="secondary-button agent-retry" disabled={busy} onClick={() => void perform(() => api.retry(run.id))}><RotateCcw size={15} aria-hidden="true" />{run.status === 'failed' ? 'Coba lagi' : 'Lanjutkan'}</button>}
    </div>
  </article>
}

function suggestions(workspace: FinanceWorkspace) {
  const recent = workspace.projects.filter((project) => project.status === 'active')
    .sort((left, right) => (right.started_on ?? '').localeCompare(left.started_on ?? ''))
  const first = recent[0]?.name
  const second = recent[1]?.name ?? first
  return [
    ...(first ? [`Project ${first} gimana kabarnya?`] : []),
    'Bulan ini paling boros di mana?',
    'Buatin PDF transaksi dari awal bulan sampai hari ini',
    ...(second ? [`Tadi beli cat buat ${second} 500rb`] : []),
  ]
}

function Composer({ draft, setDraft, working, disabled, placeholder, send, stop }: { draft: string; setDraft: (value: string) => void; working: boolean; disabled: boolean; placeholder: string; send: () => void; stop: () => void }) {
  const input = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const element = input.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${Math.min(element.scrollHeight, 200)}px`
  }, [draft])
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Phone keyboards have no Shift+Enter, so there Enter stays a new line.
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || window.matchMedia('(pointer: coarse)').matches) return
    event.preventDefault()
    if (!working) send()
  }
  return <form className="agent-composer" onSubmit={(event) => { event.preventDefault(); if (!working) send() }}>
    <textarea ref={input} id="agent-input" rows={1} value={draft} maxLength={MAX_PROMPT} onChange={(event) => setDraft(event.target.value)} onKeyDown={onKeyDown} aria-label="Pesan untuk Agent" placeholder={placeholder} disabled={disabled} />
    {working ? <button type="button" className="agent-send is-stop" onClick={stop} aria-label="Hentikan" title="Hentikan"><Square size={14} fill="currentColor" aria-hidden="true" /></button>
      : <button type="submit" className="agent-send" disabled={disabled || !draft.trim()} aria-label="Kirim" title="Kirim"><ArrowUp size={20} aria-hidden="true" /></button>}
  </form>
}

export default function AgentWorkspace({ workspace, csrfToken, live, active = true, onDataChanged, api: suppliedApi }: { workspace: FinanceWorkspace; csrfToken: string; live: boolean; active?: boolean; onDataChanged?: () => void; api?: AgentApi }) {
  if (!live && !suppliedApi) return <section className="application-state"><div><h1>Agent</h1><p>Agent bekerja dengan data asli kantor, jadi hanya bisa dipakai di dashboard yang sudah login.</p></div></section>
  return <LiveAgent workspace={workspace} csrfToken={csrfToken} active={active} onDataChanged={onDataChanged} suppliedApi={suppliedApi} />
}

function LiveAgent({ workspace, csrfToken, active, onDataChanged, suppliedApi }: { workspace: FinanceWorkspace; csrfToken: string; active: boolean; onDataChanged?: () => void; suppliedApi?: AgentApi }) {
  const token = useRef(csrfToken)
  token.current = csrfToken
  const api = useMemo(() => suppliedApi ?? createAgentApi(() => token.current), [suppliedApi])
  const session = useAgentSession(api, onDataChanged, active)
  const { state, runs, conversationId, sending, error } = session
  const [view, setView] = useState<'chat' | 'settings' | 'history'>('chat')
  const [draft, setDraft] = useState('')
  const [slow, setSlow] = useState(false)
  const [removal, setRemoval] = useState<DeleteConfirmation | null>(null)
  const [away, setAway] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const notify = useNotification()

  const loading = !state && !session.loadError
  useEffect(() => {
    if (!loading) return
    const timer = window.setTimeout(() => setSlow(true), 4000)
    return () => window.clearTimeout(timer)
  }, [loading])

  const toEnd = (smooth = false) => {
    const element = scroller.current
    if (!element) return
    pinned.current = true
    setAway(false)
    if (smooth && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) element.scrollTo({ top: element.scrollHeight, behavior: 'smooth' })
    else element.scrollTop = element.scrollHeight
  }
  useLayoutEffect(() => { if (pinned.current) toEnd() }, [runs, sending, view, error])
  useLayoutEffect(() => { pinned.current = true }, [conversationId])
  const onScroll = () => {
    const element = scroller.current
    if (!element) return
    pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80
    setAway(!pinned.current)
  }

  const focusInput = () => window.requestAnimationFrame(() => document.getElementById('agent-input')?.focus())
  const last = runs.at(-1)
  const working = isWorking(last) || sending !== null
  const elsewhere = state?.active_run && state.active_run.conversation_id !== conversationId ? state.active_run.conversation_id : null
  const provider = state?.providers.find((item) => item.active)

  const send = async () => {
    const prompt = draft.trim()
    if (!prompt || working || !state?.ready) return
    pinned.current = true
    setDraft('')
    if (!await session.send(prompt)) setDraft((current) => current || prompt)
  }
  const openConversation = (id: string | null) => {
    setView('chat')
    void session.open(id)
    if (!id) focusInput()
  }
  const remove = (item: AgentConversation) => setRemoval({
    title: 'Hapus percakapan?', description: item.title, consequence: 'Hanya riwayat percakapan yang dihapus. Data keuangan yang sudah disimpan tetap ada.', confirmLabel: 'Hapus percakapan',
    onConfirm: async () => {
      await api.deleteConversation(item.id)
      if (item.id === conversationId) void session.open(null)
      await session.refresh()
      notify('Percakapan dihapus.', 'success')
    },
  })

  if (!state) return <div className="agent-workspace"><header className="agent-head"><h1>Agent</h1></header>
    {session.loadError ? <section className="application-state application-state-error" role="alert"><div><h2>Agent belum bisa dibuka</h2><p>{session.loadError}</p><button type="button" className="primary-button" onClick={() => void session.refresh()}>Coba lagi</button></div></section>
      : <section className="application-state" role="status"><span className="application-state-mark" aria-hidden="true" /><div><h2>Menyiapkan Agent</h2><p>{slow ? 'Server sedang dibangunkan. Biasanya kurang dari satu menit.' : 'Mengambil percakapan terakhir.'}</p></div></section>}
  </div>

  const history = <Conversations items={state.conversations} current={conversationId} open={openConversation} remove={remove} />
  const empty = !runs.length && !sending && !session.opening
  return <div className="agent-workspace">
    <header className="agent-head">
      <div><h1>Agent</h1>{provider?.model && <p title={`${provider.prefix}/${provider.model}`}>{provider.prefix}/{provider.model}</p>}</div>
      <div className="agent-head-actions">
        <button type="button" className="secondary-button agent-history-toggle" aria-pressed={view === 'history'} onClick={() => setView(view === 'history' ? 'chat' : 'history')} aria-label="Riwayat"><History size={17} aria-hidden="true" /><span>Riwayat</span></button>
        <button type="button" className="secondary-button" aria-pressed={view === 'settings'} onClick={() => setView(view === 'settings' ? 'chat' : 'settings')} aria-label="Pengaturan"><Settings2 size={17} aria-hidden="true" /><span>Pengaturan</span></button>
        <button type="button" className="secondary-button" onClick={() => openConversation(null)} aria-label="Percakapan baru"><MessageSquarePlus size={17} aria-hidden="true" /><span>Percakapan baru</span></button>
      </div>
    </header>
    {view === 'settings' ? <AgentSettings api={api} state={state} refresh={session.refresh} onBack={() => setView('chat')} />
      : view === 'history' ? <div className="agent-history is-page">{history}</div>
        : <div className="agent-body">
          <aside className="agent-history" aria-label="Riwayat percakapan">{history}</aside>
          <section className="agent-chat" aria-label="Percakapan">
            <div className="agent-scroll" ref={scroller} onScroll={onScroll} tabIndex={0} role="log" aria-label="Isi percakapan" aria-live="polite" aria-relevant="additions">
              <div className="agent-column">
                {session.opening && <p className="agent-thinking" role="status"><LoaderCircle className="agent-spin" size={15} aria-hidden="true" />Membuka percakapan…</p>}
                {empty && !state.ready && <div className="agent-welcome"><h2>Hubungkan model AI dulu</h2><p>Agent butuh satu model untuk berpikir. Masukkan Base URL dan API key provider kamu, lalu pilih modelnya.</p><button type="button" className="primary-button" onClick={() => setView('settings')}>Hubungkan model</button></div>}
                {empty && state.ready && <div className="agent-welcome"><h2>Mau dibantu apa?</h2><p>Tulis seperti ngobrol biasa. Agent mencari datanya, mengerjakan, dan minta Konfirmasi sebelum menyimpan.</p>
                  <ul>{suggestions(workspace).map((item) => <li key={item}><button type="button" onClick={() => { setDraft(item); focusInput() }}>{item}</button></li>)}</ul></div>}
                {runs.map((run, index) => <Turn key={run.id} api={api} run={run} latest={index === runs.length - 1} act={session.act} />)}
                {sending !== null && <article className="agent-turn"><div className="agent-said"><p>{sending}</p></div><div className="agent-reply"><p className="agent-thinking"><LoaderCircle className="agent-spin" size={15} aria-hidden="true" />Mengirim…</p></div></article>}
                {session.reconnecting && <p className="agent-notice is-warning" role="status"><AlertTriangle size={17} aria-hidden="true" /><span>Koneksi terputus. Agent tetap bekerja, layar ini sedang menyambung ulang.</span></p>}
                {error && <p className="agent-notice is-error" role="alert"><CircleAlert size={17} aria-hidden="true" /><span>{error}</span></p>}
              </div>
            </div>
            <div className="agent-dock">
              {away && <button type="button" className="agent-to-end" onClick={() => toEnd(true)} aria-label="Ke pesan terbaru" title="Ke pesan terbaru"><ArrowDown size={18} aria-hidden="true" /></button>}
              {elsewhere && <p className="agent-notice"><LoaderCircle className="agent-spin" size={16} aria-hidden="true" /><span>Agent masih bekerja di percakapan lain. <button type="button" className="agent-link" onClick={() => openConversation(elsewhere)}>Buka</button></span></p>}
              {!state.writes_enabled && state.ready && <p className="agent-notice is-warning"><AlertTriangle size={16} aria-hidden="true" /><span>Penyimpanan sedang tidak aktif. Agent hanya bisa membaca data.</span></p>}
              <Composer draft={draft} setDraft={setDraft} working={working} disabled={!state.ready} placeholder={state.ready ? last?.status === 'awaiting' ? 'Ada yang mau diubah? Tulis saja…' : 'Tulis permintaanmu…' : 'Hubungkan model AI dulu'} send={() => void send()} stop={() => { if (last && isWorking(last)) void session.act(last.id, () => api.stop(last.id)) }} />
              <p className="agent-hint">Agent bisa keliru. Cek kartu sebelum Konfirmasi.</p>
            </div>
          </section>
        </div>}
    {removal && <DeleteConfirmationDialog confirmation={removal} onClose={() => setRemoval(null)} />}
  </div>
}
