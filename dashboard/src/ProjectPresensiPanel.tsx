import { Clock3, ImageOff, LocateFixed, RefreshCw, Search, ChevronDown } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { localAttendance } from './localAttendance'
import { sessionTouchesDay, summarizeProjectSessions } from './presensiSummary'
import PresensiExportActions from './PresensiExportActions'

type WhatsAppDeliveryStatus = 'sent' | 'pending' | 'failed' | 'unknown'

interface WhatsAppDelivery {
  status?: WhatsAppDeliveryStatus
  attempts?: number
}

interface PresensiEvidence {
  id: string
  occurred_at: string
  accuracy_m: number
  latitude: number | null
  longitude: number | null
  photo_url: string
  photo_expired?: boolean
  whatsapp_delivery?: WhatsAppDelivery
}

export interface PresensiRecord {
  id: string
  employee_id: string
  employee_name: string
  project_id: string | null
  project_name: string | null
  destination_type?: 'office' | 'project'
  destination_id?: string
  destination_name?: string
  check_in: PresensiEvidence
  check_out: PresensiEvidence | null
  status: 'active' | 'completed'
  duration_minutes: number | null
}

const DATE_TIME = new Intl.DateTimeFormat('id-ID', {
  day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta',
})
const JAKARTA_DATE = new Intl.DateTimeFormat('en-CA', {
  year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Jakarta',
})

export function jakartaDateKey(value: string | Date) {
  const parts = JAKARTA_DATE.formatToParts(new Date(value))
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')}`
}

function durationLabel(minutes: number | null) {
  if (minutes === null) return 'Belum Check-out'
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (!hours) return `${rest} menit`
  if (!rest) return `${hours} jam`
  return `${hours} jam ${rest} menit`
}

const WHATSAPP_DELIVERY_LABELS: Record<WhatsAppDeliveryStatus, string> = {
  sent: 'Terkirim',
  pending: 'Menunggu',
  failed: 'Gagal',
  unknown: 'Belum diketahui',
}

function WhatsAppDeliveryBadge({ label, delivery }: { label: string; delivery?: WhatsAppDelivery }) {
  const status = delivery?.status && delivery.status in WHATSAPP_DELIVERY_LABELS ? delivery.status : 'unknown'
  const attempts = typeof delivery?.attempts === 'number' && Number.isFinite(delivery.attempts) && delivery.attempts > 0
    ? Math.floor(delivery.attempts)
    : 0
  return <div className="presensi-whatsapp-delivery">
    <span className={`presensi-whatsapp-status ${status}`} aria-label={`Status WhatsApp ${label}: ${WHATSAPP_DELIVERY_LABELS[status]}`}><span aria-hidden="true">WA</span>{WHATSAPP_DELIVERY_LABELS[status]}</span>
    {attempts > 0 ? <span>{attempts} percobaan pengiriman</span> : null}
  </div>
}

function EvidencePhoto({ url, label, employee, expired }: { url: string; label: string; employee: string; expired?: boolean }) {
  const [failedUrl, setFailedUrl] = useState('')
  if (!url?.startsWith('/admin/api/presensi-photo.php?id=') || failedUrl === url) {
    return <div className="presensi-photo-placeholder is-unavailable" role="img" aria-label={expired ? 'Foto telah melewati masa simpan' : 'Foto tidak tersedia'}><ImageOff size={20} /><span>{expired ? 'Foto telah melewati masa simpan' : 'Foto tidak tersedia'}</span></div>
  }
  return <a className="presensi-photo-link" href={url} target="_blank" rel="noreferrer" aria-label={`Buka foto ${label} ${employee} di tab baru`}>
    <img src={url} alt={`Selfie ${label.toLocaleLowerCase('id-ID')} ${employee}`} loading="lazy" onError={() => setFailedUrl(url)} />
    <span>Buka foto</span>
  </a>
}

function validLocation(evidence: PresensiEvidence) {
  return typeof evidence.latitude === 'number' && Number.isFinite(evidence.latitude)
    && evidence.latitude >= -90 && evidence.latitude <= 90
    && typeof evidence.longitude === 'number' && Number.isFinite(evidence.longitude)
    && evidence.longitude >= -180 && evidence.longitude <= 180
}

function EvidenceCard({ label, employee, evidence }: { label: string; employee: string; evidence: PresensiEvidence | null }) {
  if (!evidence) return <article className="presensi-evidence is-empty"><div className="presensi-photo-placeholder"><Clock3 size={24} /></div><div><small>{label}</small><strong>Belum dilakukan</strong><span>Menunggu selfie dan lokasi baru.</span></div></article>
  const hasLocation = validLocation(evidence)
  const coordinate = hasLocation ? `${evidence.latitude},${evidence.longitude}` : ''
  const locationLabel = hasLocation ? `${evidence.latitude!.toFixed(6)}, ${evidence.longitude!.toFixed(6)}` : ''
  return <article className="presensi-evidence">
    <EvidencePhoto url={evidence.photo_url} label={label} employee={employee} expired={evidence.photo_expired} />
    <div>
      <small>{label}</small>
      <strong>{DATE_TIME.format(new Date(evidence.occurred_at))} WIB</strong>
      {hasLocation ? <>
        <span>{locationLabel}</span>
        <span>Akurasi GPS ±{Math.round(evidence.accuracy_m)} m</span>
        <a href={`https://www.google.com/maps?q=${encodeURIComponent(coordinate)}`} target="_blank" rel="noreferrer" aria-label={`Buka lokasi ${label} ${employee} di peta`}><LocateFixed size={13} /> Buka peta</a>
      </> : <span>Lokasi tidak tersedia pada data lama.</span>}
      <WhatsAppDeliveryBadge label={label} delivery={evidence.whatsapp_delivery} />
    </div>
  </article>
}

export default function ProjectPresensiPanel({ project, local = false }: { project: { id?: string; name: string; status?: string }; local?: boolean }) {
  const [query, setQuery] = useState('')
  const [view, setView] = useState('all')
  const [period, setPeriod] = useState<'today' | 'all' | 'range'>('all')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [summaryOpen, setSummaryOpen] = useState(false)
  const [records, setRecords] = useState<PresensiRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const activeController = useRef<AbortController | null>(null)

  const loadRecords = useCallback((clear = false) => {
    if (!project.id) { setLoading(false); return }
    if (local) {
      setRecords(localAttendance({ id: project.id, name: project.name, status: project.status }))
      setError(false)
      setLoading(false)
      return
    }
    activeController.current?.abort()
    const controller = new AbortController()
    activeController.current = controller
    setLoading(true)
    setError(false)
    if (clear) setRecords([])
    fetch(`/admin/api/presensi.php?project_id=${encodeURIComponent(project.id)}`, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Presensi unavailable (${response.status})`)
        return response.json() as Promise<{ version: string; records: PresensiRecord[] }>
      })
      .then((payload) => {
        if (payload.version !== 'presensi.admin.v1' || !Array.isArray(payload.records)) throw new Error('Invalid presensi response')
        setRecords(payload.records.filter((row) => row.project_id === project.id))
      })
      .catch((reason: unknown) => { if (!(reason instanceof DOMException && reason.name === 'AbortError')) setError(true) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
  }, [project.id, project.name, project.status, local])

  useEffect(() => {
    loadRecords(true)
    const refreshOnFocus = () => loadRecords()
    window.addEventListener('focus', refreshOnFocus)
    return () => {
      window.removeEventListener('focus', refreshOnFocus)
      activeController.current?.abort()
    }
  }, [loadRecords])

  const today = jakartaDateKey(new Date())
  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase('id-ID')
    return records.filter((record) => {
      const start = jakartaDateKey(record.check_in.occurred_at)
      const end = record.check_out ? jakartaDateKey(record.check_out.occurred_at) : today
      const inPeriod = period === 'all' || (period === 'today'
        ? record.status === 'active' || sessionTouchesDay(record, today)
        : (!fromDate || end >= fromDate) && (!toDate || start <= toDate) && (!fromDate || !toDate || fromDate <= toDate))
      const matchesQuery = !needle || `${record.employee_name} ${record.status}`.toLocaleLowerCase('id-ID').includes(needle)
      return inPeriod && matchesQuery
    })
  }, [period, query, records, today, fromDate, toDate])
  const active = filtered.filter((record) => record.status === 'active').length
  const completed = filtered.length - active
  const summary = useMemo(() => summarizeProjectSessions(filtered), [filtered])
  const allDays = [...new Set(records.map(row => jakartaDateKey(row.check_in.occurred_at)))].sort()
  const elapsedDays = allDays.length ? Math.max(1, Math.floor((Date.parse(today + 'T00:00:00Z') - Date.parse(allDays[0] + 'T00:00:00Z')) / 86400000) + 1) : 0

  if (!project.id) return <div className="project-detail-empty" role="status"><strong>Presensi belum tersedia</strong><span>Project ini belum terhubung ke presensi.</span></div>
  if (error) return <div className="project-detail-empty presensi-error" role="alert"><strong>Data presensi belum dapat dimuat.</strong><span>Data lama tidak ditampilkan.</span><button type="button" className="secondary-button" onClick={() => loadRecords(true)}>Coba lagi</button></div>
  if (loading && !records.length) return <div className="project-detail-empty" role="status" aria-live="polite"><strong>Memuat data presensi…</strong><span>Mengambil bukti terbaru dari server.</span></div>

  return <div className="project-presensi-panel" aria-busy={loading}>
    <div className="presensi-panel-actions">
      <span role="status" aria-live="polite">{loading ? 'Memperbarui data…' : local ? 'Data contoh lokal' : 'Data presensi terbaru'}</span>
      <button type="button" className="secondary-button" onClick={() => loadRecords()} disabled={loading}><RefreshCw size={15} /> Perbarui presensi</button>
    </div>
    <section className="attendance-totals" aria-label={`Ringkasan presensi ${project.name}`}>
      <article><small>Total presensi</small><strong>{filtered.length}</strong></article>
      <article><small>Sedang bekerja</small><strong className="positive">{active}</strong></article>
      <article><small>Selesai</small><strong>{completed}</strong></article>
      <article><small>Karyawan</small><strong>{summary.people}</strong></article>
      <article><small>Hari kerja</small><strong>{allDays.length}</strong></article>
      <article><small>Sejak mulai</small><strong>{elapsedDays} hari</strong></article>
      <article><small>Durasi sesi selesai</small><strong>{durationLabel(summary.completedMinutes)}</strong></article>
    </section>
    {summary.employees.length > 0 && <details className="presensi-employee-summary" onToggle={event => setSummaryOpen(event.currentTarget.open)}>
      <summary>Rekap per karyawan</summary>
      {summaryOpen && <>

      <div className="presensi-summary-scroll"><table>
        <thead><tr><th scope="col">Karyawan</th><th scope="col">Hari</th><th scope="col">Sesi</th><th scope="col">Durasi selesai</th></tr></thead>
        <tbody>{summary.employees.map(person => <tr key={person.id}><th scope="row">{person.name}</th><td>{person.days}</td><td>{person.sessions}</td><td>{durationLabel(person.minutes)}</td></tr>)}</tbody>
      </table></div>
      </>}
    </details>}
    <section className="workspace-filters project-detail-filter presensi-filters" aria-label="Cari presensi Project">
      <label className="command-search"><Search size={17} /><input aria-label="Cari presensi" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Cari nama pegawai" /></label>
      <label className="presensi-period-filter"><span>Periode</span><select aria-label="Rentang tanggal presensi" value={period} onChange={(event) => setPeriod(event.target.value as 'today' | 'all' | 'range')}><option value="today">Hari ini + sesi aktif</option><option value="all">Semua riwayat</option><option value="range">Pilih tanggal</option></select></label>
      {period === 'range' && <><label className="presensi-date-filter">Mulai<input type="date" aria-label="Tanggal mulai presensi" value={fromDate} max={toDate || undefined} onChange={event => setFromDate(event.target.value)} /></label><label className="presensi-date-filter">Sampai<input type="date" aria-label="Tanggal akhir presensi" value={toDate} min={fromDate || undefined} onChange={event => setToDate(event.target.value)} /></label></>}
      <span><strong>{filtered.length}</strong> presensi</span>
    </section>
    <PresensiExportActions
      scope={`Project ${project.name} · ${period === 'range' ? `${fromDate || 'awal'} sampai ${toDate || 'sekarang'}` : period === 'today' ? 'Hari ini dan sesi aktif' : 'Semua riwayat'} · ${view === 'active' ? 'Sesi berjalan' : view === 'completed' ? 'Sesi selesai' : 'Semua status'}${query.trim() ? ' · Pencarian: ' + query.trim() : ''} · WIB`}
      disabledReason={view === 'review' ? 'Pilih Semua, Belum pulang, atau Selesai untuk ekspor.' : loading ? 'Tunggu pembaruan data selesai.' : undefined}
      getRecords={async () => filtered.filter(row => view === 'all' || row.status === view)}
    />
    {filtered.length ? <PresensiRecords records={filtered} view={view} setView={setView} groupByDay /> : records.length
      ? query.trim()
        ? <div className="project-detail-empty"><strong>Tidak ada presensi yang cocok dengan pencarian.</strong><span>Coba kata kunci lain atau tampilkan kembali semua data.</span><button type="button" className="secondary-button" onClick={() => setQuery('')}>Hapus pencarian</button></div>
        : period === 'today'
          ? <div className="project-detail-empty"><strong>Belum ada presensi hari ini untuk {project.name}</strong><span>Riwayat Project tetap tersedia untuk diperiksa.</span><button type="button" className="secondary-button" onClick={() => setPeriod('all')}>Lihat semua riwayat</button></div>
          : <div className="project-detail-empty"><strong>Tidak ada presensi pada rentang ini.</strong><span>Ubah tanggal atau tampilkan semua riwayat.</span><button type="button" className="secondary-button" onClick={() => setPeriod('all')}>Lihat semua riwayat</button></div>
      : <div className="project-detail-empty"><strong>Belum ada presensi untuk {project.name}</strong><span>Check-in pegawai akan muncul di sini.</span><a className="secondary-button" href="/presensi/" target="_blank" rel="noreferrer">Buka halaman presensi pegawai</a></div>}
  </div>
}

const CLOCK = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' })
const DAY = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', year: 'numeric' })

function SessionTime({ evidence }: { evidence: PresensiEvidence | null }) {
  if (!evidence) return <span>—</span>
  const date = new Date(evidence.occurred_at)
  return <time dateTime={evidence.occurred_at}>{CLOCK.format(date)}<small>{DAY.format(date)}</small></time>
}

function reviewReason(record: PresensiRecord, failed: ReadonlySet<string>) {
  const proofs = [record.check_in, record.check_out].filter((proof): proof is PresensiEvidence => !!proof)
  if (proofs.some(proof => proof.whatsapp_delivery?.status === 'failed')) return 'WhatsApp gagal'
  if (proofs.some(proof => !proof.photo_expired && (failed.has(proof.photo_url) || !proof.photo_url?.startsWith('/admin/api/presensi-photo.php?id=')))) return 'Foto tidak tersedia'
  if (proofs.some(proof => !validLocation(proof))) return 'GPS tidak tersedia'
  if (record.status === 'completed' && !record.check_out) return 'Data pulang kosong'
  return ''
}

export function PresensiRecords({ records, total = records.length, view, setView, onDelete, deleteBusyId = '', groupByDay = false }: {
  records: PresensiRecord[]
  total?: number
  view: string
  setView: (key: string) => void
  onDelete?: (record: PresensiRecord) => void
  deleteBusyId?: string
  groupByDay?: boolean
}) {
  const [failedPhotos, setFailedPhotos] = useState<Set<string>>(() => new Set())
  const visible = records.filter(record => view === 'all' || (view === 'review' ? reviewReason(record, failedPhotos) : record.status === view))
  return <section className="attendance-book" aria-label="Daftar sesi"
    onErrorCapture={event => {
      if (!(event.target instanceof HTMLImageElement)) return
      const url = event.target.getAttribute('src')
      if (url) setFailedPhotos(previous => new Set(previous).add(url))
    }}
    onLoadCapture={event => {
      if (!(event.target instanceof HTMLImageElement)) return
      const url = event.target.getAttribute('src')
      if (url && failedPhotos.has(url)) setFailedPhotos(previous => {
        const remaining = new Set(previous)
        remaining.delete(url)
        return remaining
      })
    }}>
    <div className="book-switch" role="group" aria-label="Status sesi">
      {[['all', 'Semua'], ['active', 'Belum pulang'], ['completed', 'Selesai'], ['review', 'Perlu diperiksa']].map(([key, label]) =>
        <button type="button" key={key} aria-pressed={key === view} onClick={() => setView(key)}>{label}</button>)}
    </div>
    <p className="book-count" aria-live="polite">{visible.length} ditampilkan · {records.length} dari {total} sesi dimuat{total > records.length && view !== 'all' && ' · Status hanya untuk data yang dimuat'}</p>
    <div className="book-line book-head" aria-hidden="true"><span>Pegawai / tujuan</span><span>Masuk</span><span>Pulang</span><span>Durasi</span><span>Status</span><span>Bukti</span></div>
    {[...visible].sort((a, b) => groupByDay ? b.check_in.occurred_at.localeCompare(a.check_in.occurred_at) : 0).map((record, index, sorted) => {
      const issue = reviewReason(record, failedPhotos)
      const destination = record.destination_name || record.project_name || 'Kantor'
      const employee = record.employee_id?.startsWith('sample-') && record.employee_name.endsWith(' · ' + destination)
        ? record.employee_name.slice(0, -destination.length - 3)
        : record.employee_name
      const day = jakartaDateKey(record.check_in.occurred_at)
      const heading = groupByDay && (index === 0 || jakartaDateKey(sorted[index - 1].check_in.occurred_at) !== day)
      return <div key={record.id}>{heading && <h3 className="presensi-day-heading">{new Intl.DateTimeFormat('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Jakarta' }).format(new Date(record.check_in.occurred_at))}<small>{sorted.filter(item => jakartaDateKey(item.check_in.occurred_at) === day).length} presensi</small></h3>}<details className="book-session">
        <summary className="book-line">
          <span className="book-employee"><strong>{employee}</strong><small>{destination}</small></span>
          <SessionTime evidence={record.check_in} />
          <SessionTime evidence={record.check_out} />
          <span className="book-duration">{record.duration_minutes === null ? '—' : durationLabel(record.duration_minutes)}</span>
          <span className="book-status">{record.status === 'active' ? 'Belum pulang' : 'Selesai'}{issue && <small>{issue}</small>}</span>
          <span className="book-toggle"><span>Lihat</span><span>Tutup</span><ChevronDown size={15} aria-hidden="true" /></span>
        </summary>
        {onDelete && <div className="book-session-actions"><button type="button" className="danger-button" onClick={() => onDelete(record)} disabled={deleteBusyId === record.id} aria-busy={deleteBusyId === record.id}>{deleteBusyId === record.id ? 'Menghapus…' : 'Hapus sesi'}</button></div>}
        <div className="book-context">{durationLabel(record.duration_minutes)} · WIB</div>
        <div className="presensi-evidence-grid">
          <EvidenceCard label="Check-in" employee={record.employee_name} evidence={record.check_in} />
          <EvidenceCard label="Check-out" employee={record.employee_name} evidence={record.check_out} />
        </div>
      </details></div>
    })}
    {!visible.length && <div className="project-detail-empty"><strong>Tidak ada sesi yang cocok dalam data yang dimuat.</strong><button type="button" className="secondary-button" onClick={() => setView('all')}>Semua status</button></div>}
  </section>
}

export { ProjectPresensiPanel }
