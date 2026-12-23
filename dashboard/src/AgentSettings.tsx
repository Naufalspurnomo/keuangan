import { useId, useState, type FormEvent, type ReactNode } from 'react'
import { ArrowLeft, Check, CircleAlert, LoaderCircle, Pencil, PlugZap, Plus, ShieldAlert, Trash2 } from 'lucide-react'

import type { AgentApi, AgentApiType, AgentProvider, AgentState, ProviderCheck, ProviderInput } from './agentApi'
import DeleteConfirmationDialog, { type DeleteConfirmation } from './DeleteConfirmationDialog'
import { useNotification } from './Notifications'

const API_TYPE_LABEL: Record<AgentApiType, string> = { chat_completions: 'Chat Completions', responses: 'Responses API' }
const EMPTY: ProviderInput = { name: '', prefix: '', api_type: 'chat_completions', base_url: '', api_key: '', model: '' }
const messageOf = (error: unknown) => error instanceof Error ? error.message : 'Belum berhasil. Coba lagi.'

function Field({ label, required, optional, hint, children }: { label: string; required?: boolean; optional?: boolean; hint?: ReactNode; children: (id: string, hintId: string | undefined) => ReactNode }) {
  const id = useId()
  return <div className="agent-field">
    <label htmlFor={id}>{label}{required && <span className="agent-required" aria-hidden="true"> *</span>}{optional && <small> opsional</small>}</label>
    {children(id, hint ? `${id}-hint` : undefined)}
    {hint && <p id={`${id}-hint`}>{hint}</p>}
  </div>
}

export function PlainHttpWarning() {
  return <p className="agent-notice is-warning"><ShieldAlert size={17} aria-hidden="true" /><span><strong>Alamat ini HTTP, tanpa enkripsi.</strong> API key dan data keuangan yang dibaca Agent bisa disadap di jaringan. Pakai alamat HTTPS kalau ada.</span></p>
}

function ProviderForm({ api, provider, onSaved, onClose }: { api: AgentApi; provider: AgentProvider | null; onSaved: (provider: AgentProvider) => void; onClose?: () => void }) {
  const [form, setForm] = useState<ProviderInput>(provider
    ? { id: provider.id, name: provider.name, prefix: provider.prefix, api_type: provider.api_type, base_url: provider.base_url, api_key: '', model: provider.model ?? '' }
    : EMPTY)
  const [busy, setBusy] = useState<'check' | 'save' | null>(null)
  const [result, setResult] = useState<ProviderCheck | null>(null)
  const [error, setError] = useState('')
  const listId = useId()
  const set = (key: keyof ProviderInput, value: string) => {
    setForm((current) => ({ ...current, [key]: value }))
    setError('')
    if (key !== 'name' && key !== 'prefix') setResult((current) => key === 'model' && current ? { ...current, supports_tools: null } : null)
  }
  const models = result?.models ?? provider?.models ?? []
  const check = async () => {
    if (!form.base_url.trim()) { setError('Isi Base URL dulu.'); return }
    setBusy('check'); setError(''); setResult(null)
    try { setResult(await api.checkProvider(form)) } catch (reason) { setError(messageOf(reason)) } finally { setBusy(null) }
  }
  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    setBusy('save'); setError('')
    try { onSaved(await api.saveProvider(form)) } catch (reason) { setError(messageOf(reason)) } finally { setBusy(null) }
  }
  return <form className="agent-provider-form" onSubmit={(event) => void save(event)} aria-label={provider ? `Ubah ${provider.name}` : 'Add OpenAI Compatible'}>
    <header><h3>{provider ? `Ubah ${provider.name}` : 'Add OpenAI Compatible'}</h3></header>
    <div className="agent-field-grid">
      <Field label="Name" required hint="Nama bebas supaya mudah dikenali.">{(id, hint) => <input id={id} aria-describedby={hint} value={form.name} onChange={(event) => set('name', event.target.value)} placeholder="OpenAI Compatible (Prod)" maxLength={80} required autoComplete="off" />}</Field>
      <Field label="Prefix" required hint="Awalan untuk nama model di Agent.">{(id, hint) => <input id={id} aria-describedby={hint} value={form.prefix} onChange={(event) => set('prefix', event.target.value.toLowerCase().replace(/\s+/g, '-'))} placeholder="oc-prod" maxLength={40} required autoComplete="off" spellCheck={false} />}</Field>
    </div>
    <div className="agent-field-grid">
      <Field label="API Type">{(id) => <select id={id} value={form.api_type} onChange={(event) => set('api_type', event.target.value)}>{Object.entries(API_TYPE_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>}</Field>
      <Field label="Base URL" required hint="Yang berakhiran /v1.">{(id, hint) => <input id={id} aria-describedby={hint} type="url" inputMode="url" value={form.base_url} onChange={(event) => set('base_url', event.target.value)} placeholder="https://api.openai.com/v1" required autoComplete="off" spellCheck={false} />}</Field>
    </div>
    {/^\s*http:\/\//i.test(form.base_url) && <PlainHttpWarning />}
    <Field label="API Key (for Check)" hint={provider?.has_key ? `Kosongkan untuk tetap memakai key yang tersimpan (${provider.key_hint}).` : 'Disimpan terenkripsi di server dan tidak pernah dikirim balik ke browser.'}>{(id, hint) => <div className="agent-inline-field">
      <input id={id} aria-describedby={hint} type="password" value={form.api_key} onChange={(event) => set('api_key', event.target.value)} placeholder={provider?.has_key ? '••••••••' : 'sk-…'} autoComplete="new-password" spellCheck={false} />
      <button type="button" className="secondary-button" onClick={() => void check()} disabled={busy !== null}>{busy === 'check' ? <LoaderCircle className="agent-spin" size={16} aria-hidden="true" /> : <PlugZap size={16} aria-hidden="true" />}{busy === 'check' ? 'Mengecek…' : 'Check'}</button>
    </div>}</Field>
    <Field label="Model ID" optional hint={models.length ? `${models.length} model tersedia. Ketik untuk mencari.` : 'Kalau provider tidak punya /models, isi Model ID supaya dicek lewat chat/completions.'}>{(id, hint) => <>
      <input id={id} aria-describedby={hint} list={listId} value={form.model} onChange={(event) => set('model', event.target.value)} placeholder="gpt-4, claude-3-opus" autoComplete="off" spellCheck={false} />
      <datalist id={listId}>{models.map((model) => <option key={model} value={model} />)}</datalist>
    </>}</Field>
    <div aria-live="polite">
      {result && result.supports_tools !== false && <p className="agent-notice is-success"><Check size={17} aria-hidden="true" /><span><strong>Terhubung.</strong> {result.supports_tools ? 'Model ini siap dipakai Agent.' : result.models.length ? `${result.models.length} model ditemukan. Pilih satu di Model ID.` : ''}</span></p>}
      {result?.supports_tools === false && <p className="agent-notice is-warning"><CircleAlert size={17} aria-hidden="true" /><span><strong>Terhubung, tetapi model ini tidak bisa memakai alat.</strong> Agent butuh itu untuk membaca data. Pilih model lain.</span></p>}
      {error && <p className="agent-notice is-error" role="alert"><CircleAlert size={17} aria-hidden="true" /><span>{error}</span></p>}
    </div>
    <footer>
      {onClose && <button type="button" className="secondary-button" onClick={onClose} disabled={busy !== null}>Batal</button>}
      <button type="submit" className="primary-button" disabled={busy !== null}>{busy === 'save' && <LoaderCircle className="agent-spin" size={16} aria-hidden="true" />}{busy === 'save' ? 'Mengecek dan menyimpan…' : 'Simpan'}</button>
    </footer>
  </form>
}

function ProviderRow({ api, provider, onChanged, onEdit, onDelete }: { api: AgentApi; provider: AgentProvider; onChanged: () => Promise<unknown>; onEdit: () => void; onDelete: () => void }) {
  const [model, setModel] = useState(provider.model ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const notify = useNotification()
  const id = useId()
  const current = provider.active && provider.model === model.trim()
  const activate = async () => {
    setBusy(true); setError('')
    try { await api.activateProvider(provider.id, model.trim()); await onChanged(); notify(`Agent sekarang memakai ${provider.prefix}/${model.trim()}.`, 'success') } catch (reason) { setError(messageOf(reason)) } finally { setBusy(false) }
  }
  return <li className="agent-provider">
    <div className="agent-provider-head">
      <div><h3>{provider.name}{provider.active && <span className="agent-chip"><Check size={12} aria-hidden="true" />Dipakai</span>}</h3><p>{provider.base_url}</p><p>{API_TYPE_LABEL[provider.api_type]} · {provider.has_key ? `Key ${provider.key_hint}` : 'Tanpa key'}</p></div>
      <div className="agent-provider-actions">
        <button type="button" className="agent-icon-button" onClick={onEdit} aria-label={`Ubah ${provider.name}`} title="Ubah"><Pencil size={17} aria-hidden="true" /></button>
        <button type="button" className="agent-icon-button is-danger" onClick={onDelete} aria-label={`Hapus ${provider.name}`} title="Hapus"><Trash2 size={17} aria-hidden="true" /></button>
      </div>
    </div>
    <div className="agent-field">
      <label htmlFor={id}>Model</label>
      <div className="agent-inline-field">
        <div className="agent-prefixed"><span aria-hidden="true">{provider.prefix}/</span><input id={id} list={`${id}-models`} value={model} onChange={(event) => { setModel(event.target.value); setError('') }} placeholder="Pilih atau ketik Model ID" autoComplete="off" spellCheck={false} /></div>
        <datalist id={`${id}-models`}>{provider.models.map((item) => <option key={item} value={item} />)}</datalist>
        <button type="button" className="secondary-button" onClick={() => void activate()} disabled={busy || current || !model.trim()}>{busy && <LoaderCircle className="agent-spin" size={16} aria-hidden="true" />}{busy ? 'Mengetes…' : current ? 'Sedang dipakai' : 'Pakai model ini'}</button>
      </div>
      {provider.models.length > 0 && <p>{provider.models.length} model tersedia. Kosongkan lalu ketik untuk mencari.</p>}
    </div>
    {!provider.encrypted_transport && <PlainHttpWarning />}
    {error && <p className="agent-notice is-error" role="alert"><CircleAlert size={17} aria-hidden="true" /><span>{error}</span></p>}
  </li>
}

export default function AgentSettings({ api, state, refresh, onBack }: { api: AgentApi; state: AgentState; refresh: () => Promise<unknown>; onBack: () => void }) {
  const [editing, setEditing] = useState<string | 'new' | null>(state.providers.length ? null : 'new')
  const [removal, setRemoval] = useState<DeleteConfirmation | null>(null)
  const notify = useNotification()
  const saved = async (provider: AgentProvider) => {
    await refresh()
    setEditing(null)
    notify(provider.active ? `Agent siap memakai ${provider.prefix}/${provider.model}.` : `${provider.name} tersimpan. Pilih modelnya, lalu tekan Pakai model ini.`, 'success')
  }
  return <div className="agent-settings">
    <button type="button" className="agent-back" onClick={onBack}><ArrowLeft size={17} aria-hidden="true" />Kembali ke percakapan</button>
    <section aria-labelledby="agent-provider-title">
      <header className="agent-section-head"><div><h2 id="agent-provider-title">Model AI</h2><p>Hubungkan provider yang kompatibel dengan OpenAI. Data keuangan yang diperlukan untuk menjawab dikirim ke provider ini.</p></div>
        {editing === null && <button type="button" className="secondary-button" onClick={() => setEditing('new')}><Plus size={16} aria-hidden="true" />Tambah provider</button>}</header>
      {editing === 'new' && <ProviderForm api={api} provider={null} onSaved={(provider) => void saved(provider)} onClose={state.providers.length ? () => setEditing(null) : undefined} />}
      {state.providers.length > 0 && <ul className="agent-providers">{state.providers.map((provider) => editing === provider.id
        ? <li key={provider.id}><ProviderForm api={api} provider={provider} onSaved={(next) => void saved(next)} onClose={() => setEditing(null)} /></li>
        : <ProviderRow key={`${provider.id}-${provider.model}-${provider.active}`} api={api} provider={provider} onChanged={refresh} onEdit={() => setEditing(provider.id)} onDelete={() => setRemoval({
            title: 'Hapus provider?', description: 'API key yang tersimpan ikut dihapus dari server.', details: [{ label: 'Provider', value: provider.name }, { label: 'Base URL', value: provider.base_url }],
            consequence: provider.active ? 'Agent tidak bisa dipakai sampai model lain dipilih.' : undefined, confirmLabel: 'Hapus provider',
            onConfirm: async () => { await api.deleteProvider(provider.id); await refresh(); notify('Provider dihapus.', 'success') },
          })} />)}</ul>}
    </section>
    <section aria-labelledby="agent-memory-title">
      <header className="agent-section-head"><div><h2 id="agent-memory-title">Ingatan kantor</h2><p>Istilah dan kebiasaan yang Agent ingat di semua percakapan. Bilang “ingat ya, …” di percakapan untuk menambah.</p></div></header>
      {state.memories.length ? <ul className="agent-memories">{state.memories.map((memory) => <li key={memory.id}><span>{memory.content}</span><button type="button" className="agent-icon-button is-danger" aria-label={`Lupakan: ${memory.content}`} title="Lupakan" onClick={() => setRemoval({
        title: 'Lupakan ini?', description: memory.content, confirmLabel: 'Lupakan',
        onConfirm: async () => { await api.deleteMemory(memory.id); await refresh() },
      })}><Trash2 size={17} aria-hidden="true" /></button></li>)}</ul> : <p className="agent-muted">Belum ada yang diingat.</p>}
    </section>
    {removal && <DeleteConfirmationDialog confirmation={removal} onClose={() => setRemoval(null)} />}
  </div>
}
