import ModalLayer from './ModalLayer'
import { useModalDialog } from './CanonicalDebtForms'
import { useEffect, useRef, useState } from 'react'
import { useNotification } from './Notifications'

import {
  reviewErrorMessage,
  type InboxReviewAction,
  type InboxReviewApi,
  type InboxReviewCommand,
  type InboxReviewDetail,
  type InboxReviewItem,
  type InboxReviewList,
} from './inboxReviewApi'
import RefreshButton from './RefreshButton'

interface Props {
  api: InboxReviewApi
  csrfToken: string
  readOnly?: boolean
}

interface PendingDecision {
  action: InboxReviewAction
  command: InboxReviewCommand
}

function displayTime(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat('id-ID', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta',
  }).format(date)
}

const EVENT_LABELS: Record<string, string> = { text: 'Pesan teks', image: 'Foto', document: 'Dokumen', audio: 'Pesan suara', video: 'Video' }

function eventLabel(value: string) {
  return EVENT_LABELS[value.toLowerCase()] ?? 'Pesan'
}

function providerLabel(value: string) {
  return /telegram/i.test(value) ? 'Telegram' : 'WhatsApp'
}

function ReviewList({ items, selected, select }: { items: InboxReviewItem[]; selected?: string; select: (item: InboxReviewItem) => void }) {
  if (!items.length) return <p className="inbox-review-empty">Tidak ada pesan yang perlu dicek.</p>
  return <ul className="inbox-review-list">{items.map((item) => <li key={item.eventKey}>
    <button
      type="button"
      className={selected === item.eventKey ? 'is-selected' : ''}
      aria-current={selected === item.eventKey ? 'true' : undefined}
      aria-label={`Buka ${eventLabel(item.eventType)}, ${displayTime(item.receivedAt)}`}
      onClick={() => select(item)}
    >
      <span><strong>{eventLabel(item.eventType)}</strong><small>{providerLabel(item.provider)}{item.isGroup ? ' · grup' : ''}</small></span>
      <span><small>{displayTime(item.receivedAt)}</small></span>
    </button>
  </li>)}</ul>
}

function Confirmation({ decision, close, confirm, busy }: { decision: PendingDecision; close: () => void; confirm: () => void; busy: boolean }) {
  const ignore = decision.action === 'ignore'
  const dialog = useModalDialog(close, true, !busy)
  return <ModalLayer>
    <section ref={dialog.dialogRef} onKeyDown={dialog.onKeyDown} className="modal-card inbox-review-confirm" role="dialog" aria-modal="true" aria-labelledby="inbox-review-confirm-title" tabIndex={-1}>
      <h2 id="inbox-review-confirm-title">{ignore ? 'Abaikan pesan ini?' : 'Pesan ini sudah tercatat?'}</h2>
      <p>{ignore
        ? 'Pesan ini tidak akan muncul lagi dan tidak bisa dikembalikan.'
        : 'Pastikan transaksinya memang sudah ada di dashboard. Tanda ini tidak bisa dibatalkan.'}</p>
      <div className="modal-actions">
        <button type="button" className="secondary-button" onClick={close} disabled={busy}>Batal</button>
        <button type="button" className={ignore ? 'danger-button' : 'primary-button'} onClick={confirm} disabled={busy}>
          {busy ? 'Menyimpan…' : ignore ? 'Ya, abaikan' : 'Ya, sudah tercatat'}
        </button>
      </div>
    </section>
  </ModalLayer>
}

export function InboxReviewWorkspace({ api, csrfToken, readOnly = false }: Props) {
  const [list, setList] = useState<InboxReviewList>()
  const [selected, setSelected] = useState<InboxReviewItem>()
  const [detail, setDetail] = useState<InboxReviewDetail>()
  const [reason, setReason] = useState('')
  const [loading, setLoading] = useState(true)
  const [detailLoading, setDetailLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const notify = useNotification()
  const [pending, setPending] = useState<PendingDecision>()
  const uncertainCommand = useRef<InboxReviewCommand>()

  const load = async (offset = list?.offset ?? 0) => {
    setLoading(true)
    setError('')
    try {
      setList(await api.list({ offset, limit: 25 }))
    } catch (failure) {
      setError(reviewErrorMessage(failure))
    } finally { setLoading(false) }
  }

  useEffect(() => { void load() }, [api])

  const select = async (item: InboxReviewItem) => {
    setSelected(item)
    setDetail(undefined)
    setReason('')
    setError('')
    setPending(undefined)
    uncertainCommand.current = undefined
    setDetailLoading(true)
    try {
      setDetail(await api.detail(item.eventKey))
    } catch (failure) {
      setError(reviewErrorMessage(failure))
    } finally { setDetailLoading(false) }
  }

  const decide = (action: InboxReviewAction) => {
    if (!detail || !reason.trim() || reason.trim().length > 1000) return
    const command = api.command({
      eventKey: detail.eventKey,
      action,
      reason,
      expectedStatus: detail.status,
    })
    setPending({ action, command })
  }

  const confirm = async () => {
    if (!pending) return
    setBusy(true)
    setError('')
    try {
      await pending.command.submit({ csrfToken })
      uncertainCommand.current = undefined
      setPending(undefined)
      setSelected(undefined)
      setDetail(undefined)
      setReason('')
      notify('Pesan selesai dicek.', 'success')
      setList(await api.list({ offset: list?.offset ?? 0, limit: 25 }))
    } catch (failure) {
      if (failure && typeof failure === 'object' && 'uncertain' in failure && failure.uncertain === true) {
        uncertainCommand.current = pending.command
      } else {
        uncertainCommand.current = undefined
      }
      setPending(undefined)
      const message = reviewErrorMessage(failure)
      setError(message)
      notify(message, 'error')
    } finally { setBusy(false) }
  }

  const writesEnabled = !readOnly && list?.writesEnabled === true
  const canIgnore = writesEnabled && list.allowedActions.includes('ignore')
  const canConfirm = writesEnabled && list.allowedActions.includes('confirm_processed')
  const validReason = reason.trim().length > 0 && reason.trim().length <= 1000

  return <section className="inbox-review-workspace" aria-labelledby="inbox-review-title">
    <header className="page-heading inbox-review-heading">
      <div><p className="eyebrow">PESAN WHATSAPP</p><h1 id="inbox-review-title">Perlu Ditinjau</h1><p>Pesan WhatsApp yang gagal diproses muncul di sini. Cek apakah transaksinya sudah tercatat, lalu tandai selesai atau abaikan.</p></div>
      <RefreshButton label="Muat ulang daftar" loading={loading} onClick={() => void load(list?.offset ?? 0)} />
    </header>

    {error && <p role="alert" className="form-error">{error}</p>}
    {loading ? <p role="status">Memuat pesan…</p> : <div className="inbox-review-grid">
      <section className="inbox-review-panel" aria-label="Daftar pesan">
        <header><h2>Belum dicek</h2><span>{list?.total ?? 0}</span></header>
        <ReviewList items={list?.items ?? []} selected={selected?.eventKey} select={(item) => void select(item)} />
        {list && <nav className="inbox-review-pagination" aria-label="Halaman pesan">
          <span>{list.items.length ? `${list.offset + 1}–${list.offset + list.items.length}` : '0'} dari {list.total}</span>
          <div>
            <button type="button" className="secondary-button" aria-label="Halaman sebelumnya" disabled={loading || list.offset === 0} onClick={() => void load(Math.max(0, list.offset - list.limit))}>Sebelumnya</button>
            <button type="button" className="secondary-button" aria-label="Halaman berikutnya" disabled={loading || !list.hasMore} onClick={() => void load(list.offset + list.limit)}>Berikutnya</button>
          </div>
        </nav>}
      </section>

      <section className="inbox-review-panel inbox-review-detail" aria-label="Detail pesan">
        {!selected && <p className="inbox-review-empty">Pilih pesan untuk melihat isinya.</p>}
        {selected && detailLoading && <p role="status">Membuka pesan…</p>}
        {detail && <>
          <header><h2>{eventLabel(detail.eventType)}</h2><span className="status-chip">Belum dicek</span></header>
          <dl className="inbox-review-facts">
            <div><dt>Dari</dt><dd>{providerLabel(detail.provider)}</dd></div>
            <div><dt>Sudah dicoba</dt><dd>{detail.attempts} kali</dd></div>
            <div><dt>Diterima</dt><dd>{displayTime(detail.receivedAt)}</dd></div>
            <div><dt>Berisi transaksi</dt><dd>{detail.financeSignal ? 'Ya' : 'Tidak'}</dd></div>
            <div><dt>Media</dt><dd>{detail.mediaAvailable ? 'Ada lampiran' : 'Tidak ada'}</dd></div>
          </dl>
          <div className="inbox-review-body"><h3>Isi pesan</h3><pre>{detail.bodyText || '(kosong)'}</pre></div>
          {detail.quotedMessageId && <p className="inbox-review-quote">Membalas pesan: <code>{detail.quotedMessageId}</code></p>}
          {!writesEnabled ? <p className="inbox-review-readonly">Pesan ini hanya bisa dilihat.</p> : <div className="inbox-review-actions">
            <label>Catatan<textarea aria-label="Catatan" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={1000} rows={4} placeholder="Contoh: sudah dicatat manual tanggal 12." /></label>
            <small>{reason.length}/1000 karakter</small>
            <div>
              {canIgnore && <button type="button" className="danger-button" disabled={!validReason || busy} onClick={() => decide('ignore')}>Abaikan</button>}
              {canConfirm && <button type="button" className="primary-button" disabled={!validReason || busy} onClick={() => decide('confirm_processed')}>Sudah tercatat</button>}
            </div>
          </div>}
        </>}
      </section>
    </div>}
    {pending && <Confirmation decision={pending} close={() => setPending(undefined)} confirm={() => void confirm()} busy={busy} />}
  </section>
}

export default InboxReviewWorkspace
