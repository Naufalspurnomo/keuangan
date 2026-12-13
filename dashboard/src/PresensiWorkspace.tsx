import { RefreshCw, Search } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'

import { localAttendance, type LocalDestination } from './localAttendance'
import { jakartaDateKey, PresensiRecords, type PresensiRecord } from './ProjectPresensiPanel'
import EmployeePreview from './EmployeePreview'
import EmployeeDirectory from './EmployeeDirectory'

interface PresensiFeed {
  version: string
  records: PresensiRecord[]
  summary: { total: number; active: number; completed: number }
  pagination: { limit: number; offset: number; next_offset: number | null }
}

type DestinationFilter = 'all' | 'office' | 'project'
type PeriodFilter = 'today' | 'all'

const PAGE_SIZE = 50

export default function PresensiWorkspace({ localProjects }: { localProjects?: readonly LocalDestination[] }) {
  const [employees, setEmployees] = useState(() => window.location.hash === '#presensi?view=karyawan')
  if (import.meta.env.DEV && !localProjects) return <AttendanceFeed />
  const selectView = (showEmployees: boolean) => {
    setEmployees(showEmployees)
    window.history.replaceState(window.history.state, '', showEmployees ? '#presensi?view=karyawan' : '#presensi')
  }
  return <>
    <nav className="book-switch employee-nav" aria-label="Menu presensi">
      <button aria-pressed={!employees} onClick={() => selectView(false)}>Presensi harian</button>
      <button aria-pressed={employees} onClick={() => selectView(true)}>Karyawan</button>
    </nav>
    <div hidden={employees}><AttendanceFeed localProjects={localProjects} /></div>
    {employees && (import.meta.env.DEV && localProjects ? <EmployeePreview /> : <EmployeeDirectory />)}
  </>
}

function AttendanceFeed({ localProjects }: { localProjects?: readonly LocalDestination[] }) {
  const [destination, setDestination] = useState<DestinationFilter>('all')
  const [period, setPeriod] = useState<PeriodFilter>('today')
  const [search, setSearch] = useState('')
  const [settledSearch, setSettledSearch] = useState('')
  const [records, setRecords] = useState<PresensiRecord[]>([])
  const [summary, setSummary] = useState({ total: 0, active: 0, completed: 0 })
  const [nextOffset, setNextOffset] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState(false)
  const [view, setView] = useState('all')
  const panel = useRef<HTMLElement>(null)
  const controllerRef = useRef<AbortController | null>(null)

  useEffect(() => {
    const timeout = window.setTimeout(() => setSettledSearch(search.trim()), 250)
    return () => window.clearTimeout(timeout)
  }, [search])

  const loadRecords = useCallback(async (offset = 0, append = false) => {
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    setError(false)
    setLoading(!append)
    setLoadingMore(append)
    if (!append) {
      setRecords([])
      setNextOffset(null)
    }

    if (localProjects) {
      const needle = settledSearch.toLocaleLowerCase('id-ID')
      const today = jakartaDateKey(new Date())
      const entries = [null, ...localProjects].flatMap(project => localAttendance(project))
        .filter(row => destination === 'all' || row.destination_type === destination)
        .filter(row => period === 'all' || row.status === 'active' || jakartaDateKey(row.check_in.occurred_at) === today)
        .filter(row => !needle || `${row.employee_name} ${row.destination_name}`.toLocaleLowerCase('id-ID').includes(needle))
        .sort((a, b) => b.check_in.occurred_at.localeCompare(a.check_in.occurred_at))
      const active = entries.filter(row => row.status === 'active').length
      const end = offset + PAGE_SIZE
      setRecords(entries.slice(0, end))
      setSummary({ total: entries.length, active, completed: entries.length - active })
      setNextOffset(entries.length > end ? end : null)
      setLoading(false)
      setLoadingMore(false)
      return
    }

    const params = new URLSearchParams({ destination, period, limit: String(PAGE_SIZE), offset: String(offset) })
    if (settledSearch) params.set('search', settledSearch)
    try {
      const response = await fetch(`/admin/api/presensi-all.php?${params.toString()}`, {
        credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
      })
      if (!response.ok) throw new Error(`Presensi unavailable (${response.status})`)
      const payload = await response.json() as PresensiFeed
      if (payload.version !== 'presensi.admin.feed.v1'
        || !Array.isArray(payload.records)
        || !payload.summary || !payload.pagination
        || !Number.isFinite(payload.summary.total)
        || !Number.isFinite(payload.summary.active)
        || !Number.isFinite(payload.summary.completed)
        || !(payload.pagination.next_offset === null || Number.isInteger(payload.pagination.next_offset))) {
        throw new Error('Invalid presensi response')
      }
      setRecords((current) => append ? [...current, ...payload.records] : payload.records)
      setSummary(payload.summary)
      setNextOffset(payload.pagination.next_offset)
    } catch (reason) {
      if (!(reason instanceof DOMException && reason.name === 'AbortError')) setError(true)
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }, [destination, period, settledSearch, localProjects])

  useEffect(() => {
    void loadRecords()
    return () => controllerRef.current?.abort()
  }, [loadRecords])

  useEffect(() => {
    const refreshOnFocus = () => {
      // Returning from a photo or map must keep the open session and loaded pages.
      if (!panel.current?.closest('[hidden]') && !panel.current?.querySelector('.book-session[open]') && records.length <= PAGE_SIZE && !loadingMore) void loadRecords()
    }
    window.addEventListener('focus', refreshOnFocus)
    return () => window.removeEventListener('focus', refreshOnFocus)
  }, [loadRecords, records.length, loadingMore])

  const retry = () => { void loadRecords() }

  return <section ref={panel} className="project-presensi-panel global-presensi-workspace" aria-label="Presensi seluruh pegawai" aria-busy={loading || loadingMore}>
    <div className="presensi-panel-actions">
      <span role="status" aria-live="polite">{loading ? 'Memuat data…' : loadingMore ? 'Memuat data berikutnya…' : error ? 'Pembaruan gagal' : localProjects ? 'Data contoh lokal' : 'Data presensi terbaru'}</span>
      <button type="button" className="secondary-button" onClick={retry} disabled={loading || loadingMore}><RefreshCw size={15} /> Perbarui presensi</button>
    </div>
    {error && <div className="project-detail-empty presensi-error" role="alert">
      <strong>Data presensi belum dapat dimuat.</strong>
      <span>Periksa koneksi dan akses admin, lalu coba lagi.</span>
      <button type="button" className="secondary-button" onClick={retry} disabled={loading}>Coba lagi</button>
    </div>}
    {!loading && !error && <section className="attendance-totals" aria-label="Ringkasan presensi">
      <article><small>Total presensi</small><strong>{summary.total}</strong></article>
      <article><small>Sedang bekerja</small><strong className="positive">{summary.active}</strong></article>
      <article><small>Selesai</small><strong>{summary.completed}</strong></article>
    </section>}
    <section className="workspace-filters project-detail-filter presensi-filters" aria-label="Filter presensi">
      <label className="command-search"><Search size={17} /><input aria-label="Cari pegawai atau tujuan" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Cari pegawai atau tujuan" /></label>
      <label className="presensi-select-filter"><span>Tujuan</span><select aria-label="Tujuan presensi" value={destination} onChange={(event) => setDestination(event.target.value as DestinationFilter)}>
        <option value="all">Semua tujuan</option><option value="office">Kantor</option><option value="project">Project</option>
      </select></label>
      <label className="presensi-select-filter"><span>Periode</span><select aria-label="Rentang tanggal presensi" value={period} onChange={(event) => setPeriod(event.target.value as PeriodFilter)}>
        <option value="today">Hari ini + sesi aktif</option><option value="all">Semua riwayat</option>
      </select></label>

    </section>
    {loading && !records.length ? <div className="project-detail-empty" role="status" aria-live="polite"><strong>Memuat data presensi…</strong><span>Mengambil bukti terbaru dari server.</span></div>
      : records.length ? <>
        <PresensiRecords records={records} total={summary.total} view={view} setView={setView} />
        {nextOffset !== null && <div className="presensi-load-more"><button type="button" className="secondary-button" onClick={() => { void loadRecords(nextOffset, true) }} disabled={loadingMore}>{loadingMore ? 'Memuat…' : `Muat berikutnya · ${Math.max(0, summary.total - records.length)} tersisa`}</button></div>}
      </>
      : !error && <div className="project-detail-empty"><strong>{search.trim() ? 'Tidak ada presensi yang cocok dengan pencarian.' : 'Belum ada presensi untuk filter ini.'}</strong><span>{search.trim() ? 'Coba nama pegawai atau tujuan lain.' : 'Check-in pegawai akan muncul di sini setelah bukti pertama dikirim.'}</span>{search.trim() && <button type="button" className="secondary-button" onClick={() => setSearch('')}>Hapus pencarian</button>}</div>}
  </section>
}
