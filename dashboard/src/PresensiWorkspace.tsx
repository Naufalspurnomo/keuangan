import { QrCode, Search } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'

import { localAttendance, type LocalDestination } from './localAttendance'
import { jakartaDateKey, PresensiRecords, type PresensiRecord } from './ProjectPresensiPanel'
import EmployeePreview from './EmployeePreview'
import EmployeeDirectory from './EmployeeDirectory'
import { sessionTouchesDay, summarizeProjectSessions } from './presensiSummary'
import PresensiExportActions from './PresensiExportActions'
import DeleteConfirmationDialog from './DeleteConfirmationDialog'
import { useNotification } from './Notifications'
import RefreshButton from './RefreshButton'
import ProjectPresensiQrDialog from './ProjectPresensiQrDialog'
import { RouteActivityProvider } from './RouteActivity'

interface PresensiFeed {
  version: string
  records: PresensiRecord[]
  summary: { total: number; active: number; completed: number; people?: number; completed_minutes?: number; destinations?: { name: string; destination_id: string; destination_type: string; sessions: number; minutes: number; people: number }[]; employees?: { id: string; name: string; sessions: number; minutes: number; days: number; destinations: number }[] }
  pagination: { limit: number; offset: number; next_offset: number | null }
}

type DestinationFilter = 'all' | 'office' | 'project'
type PeriodFilter = 'today' | 'all' | 'range'

const PAGE_SIZE = 50
const DELETE_DATE = new Intl.DateTimeFormat('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Jakarta' })

function employeeViewFromHash() {
  const [, query = ''] = window.location.hash.split('?')
  return new URLSearchParams(query).get('view') === 'karyawan'
}

function employeeViewHash(showEmployees: boolean) {
  const [page, query = ''] = window.location.hash.split('?')
  const params = new URLSearchParams(query)
  if (showEmployees) params.set('view', 'karyawan')
  else params.delete('view')
  const rest = params.toString()
  return `${page || '#presensi'}${rest ? `?${rest}` : ''}`
}

export default function PresensiWorkspace({ localProjects, csrfToken = '' }: { localProjects?: readonly LocalDestination[]; csrfToken?: string }) {
  const initialEmployees = employeeViewFromHash()
  const [employees, setEmployees] = useState(initialEmployees)
  const [employeesVisited, setEmployeesVisited] = useState(initialEmployees)
  const [historyTarget, setHistoryTarget] = useState<{ id: string; name: string } | null>(null)
  if (import.meta.env.DEV && !localProjects) return <AttendanceFeed csrfToken={csrfToken} />
  const selectView = (showEmployees: boolean) => {
    if (showEmployees) setEmployeesVisited(true)
    setEmployees(showEmployees)
    window.history.replaceState(window.history.state, '', employeeViewHash(showEmployees))
  }
  return <>
    <nav className="book-switch employee-nav" aria-label="Menu presensi">
      <button aria-pressed={!employees} onClick={() => selectView(false)}>Presensi harian</button>
      <button aria-pressed={employees} onClick={() => selectView(true)}>Karyawan</button>
    </nav>
    <div hidden={employees}><RouteActivityProvider active={!employees}><AttendanceFeed localProjects={localProjects} historyTarget={historyTarget} csrfToken={csrfToken} /></RouteActivityProvider></div>
    {employeesVisited && <div hidden={!employees}><RouteActivityProvider active={employees}>{import.meta.env.DEV && localProjects ? <EmployeePreview /> : <EmployeeDirectory onShowHistory={(id, name) => {
      setHistoryTarget({ id, name })
      selectView(false)
    }} />}</RouteActivityProvider></div>}
  </>
}

function AttendanceFeed({ localProjects, historyTarget, csrfToken = '' }: { localProjects?: readonly LocalDestination[]; historyTarget?: { id: string; name: string } | null; csrfToken?: string }) {
  const [officeQrOpen, setOfficeQrOpen] = useState(false)
  const [destination, setDestination] = useState<DestinationFilter>('all')
  const [period, setPeriod] = useState<PeriodFilter>('today')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [employeeFilter, setEmployeeFilter] = useState('')
  const [destinationFilter, setDestinationFilter] = useState('')
  const [catalog, setCatalog] = useState<{ employees: { id: string; name: string }[]; destinations: { destination_id: string; name: string }[] } | null>(null)
  const [catalogLoading, setCatalogLoading] = useState(false)
  const [catalogError, setCatalogError] = useState(false)
  const catalogRequested = useRef(false)
  const [search, setSearch] = useState('')
  const [settledSearch, setSettledSearch] = useState('')
  const [records, setRecords] = useState<PresensiRecord[]>([])
  const [localRecords, setLocalRecords] = useState<PresensiRecord[]>([])
  const [summary, setSummary] = useState<PresensiFeed['summary']>({ total: 0, active: 0, completed: 0 })
  const [nextOffset, setNextOffset] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState(false)
  const [view, setView] = useState('all')
  const [deleteBusy, setDeleteBusy] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<PresensiRecord | null>(null)
  const notify = useNotification()
  const panel = useRef<HTMLElement>(null)
  const controllerRef = useRef<AbortController | null>(null)

  useEffect(() => {
    if (!historyTarget) return
    setEmployeeFilter(historyTarget.id)
    setDestinationFilter('')
    setDestination('all')
    setPeriod('all')
    setSearch('')
    setSettledSearch('')
    setView('all')
  }, [historyTarget])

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
        .filter(row => !employeeFilter || row.employee_id === employeeFilter)
        .filter(row => !destinationFilter || (row.destination_id ?? row.project_id) === destinationFilter)
        .filter(row => period === 'all' || (period === 'today' ? row.status === 'active' || sessionTouchesDay(row, today)
          : (!fromDate || (row.check_out ? jakartaDateKey(row.check_out.occurred_at) : today) >= fromDate) && (!toDate || jakartaDateKey(row.check_in.occurred_at) <= toDate)))
        .filter(row => !needle || `${row.employee_name} ${row.destination_name}`.toLocaleLowerCase('id-ID').includes(needle))
        .sort((a, b) => b.check_in.occurred_at.localeCompare(a.check_in.occurred_at))
      const active = entries.filter(row => row.status === 'active').length
      const end = offset + PAGE_SIZE
      const localSummary = summarizeProjectSessions(entries)
      const destinations = [...new Map(entries.map(row => [(row.destination_type ?? 'project') + ':' + (row.destination_id ?? row.project_id), row])).entries()].map(([key, row]) => {
        const grouped = entries.filter(entry => (entry.destination_type ?? 'project') + ':' + (entry.destination_id ?? entry.project_id) === key)
        const stats = summarizeProjectSessions(grouped)
        return { name: row.destination_name ?? row.project_name ?? '', destination_id: row.destination_id ?? row.project_id ?? '', destination_type: row.destination_type ?? 'project', sessions: stats.sessions, minutes: stats.completedMinutes, people: stats.people }
      })
      setRecords(entries.slice(0, end))
      setLocalRecords(entries)
      setSummary({ total: entries.length, active, completed: entries.length - active, people: localSummary.people, completed_minutes: localSummary.completedMinutes, destinations,
        employees: localSummary.employees.map(person => ({ ...person, destinations: new Set(entries.filter(row => row.employee_id === person.id).map(row => (row.destination_type ?? 'project') + ':' + (row.destination_id ?? row.project_id))).size })) })
      setNextOffset(entries.length > end ? end : null)
      setLoading(false)
      setLoadingMore(false)
      return
    }

    const params = new URLSearchParams({ destination, period, limit: String(PAGE_SIZE), offset: String(offset) })
    if (settledSearch) params.set('search', settledSearch)
    if (employeeFilter) params.set('employee_id', employeeFilter)
    if (destinationFilter) params.set('destination_id', destinationFilter)
    if (period === 'range' && fromDate) params.set('from', fromDate)
    if (period === 'range' && toDate) params.set('to', toDate)
    try {
      const response = await fetch(`/admin/api/presensi-all.php?${params.toString()}`, {
        credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
      })
      if (!response.ok) throw new Error(`Presensi belum bisa dibuka (${response.status})`)
      const payload = await response.json() as PresensiFeed
      if (payload.version !== 'presensi.admin.feed.v1'
        || !Array.isArray(payload.records)
        || !payload.summary || !payload.pagination
        || !Number.isFinite(payload.summary.total)
        || !Number.isFinite(payload.summary.active)
        || !Number.isFinite(payload.summary.completed)
        || !(payload.pagination.next_offset === null || Number.isInteger(payload.pagination.next_offset))) {
        throw new Error('Data presensi tidak terbaca. Coba lagi.')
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
  }, [destination, period, settledSearch, localProjects, fromDate, toDate, employeeFilter, destinationFilter])

  const deletePresensi = useCallback(async (record: PresensiRecord) => {
    if (!csrfToken) return
    setDeleteBusy(record.id)
    try {
      const response = await fetch('/admin/api/presensi-delete.php', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
        body: JSON.stringify({ pair_id: record.id }),
      })
      const payload = await response.json() as { pair_id?: string; error?: { message?: string } }
      if (!response.ok || payload.pair_id !== record.id) throw new Error(payload.error?.message || 'Presensi belum terhapus. Coba lagi.')
      notify(`Presensi ${record.employee_name} dihapus.`, 'success')
      await loadRecords()
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : 'Presensi belum terhapus. Coba lagi.'
      notify(message, 'error')
      throw reason instanceof Error ? reason : new Error(message)
    } finally { setDeleteBusy('') }
  }, [csrfToken, loadRecords, notify])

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

  const loadCatalog = async () => {
    if (catalogRequested.current) return
    catalogRequested.current = true
    setCatalogLoading(true)
    setCatalogError(false)
    try {
      if (localProjects) {
        const all = [null, ...localProjects].flatMap(project => localAttendance(project))
        setCatalog({
          employees: [...new Map(all.map(row => [row.employee_id, { id: row.employee_id, name: row.employee_name }])).values()],
          destinations: [...new Map(all.map(row => [row.destination_id ?? row.project_id ?? '', { destination_id: row.destination_id ?? row.project_id ?? '', name: row.destination_name ?? row.project_name ?? 'Kantor' }])).values()],
        })
      } else {
        const response = await fetch('/admin/api/presensi-all.php?destination=all&period=all&limit=1&offset=0', { credentials: 'same-origin', cache: 'no-store' })
        if (!response.ok) throw new Error()
        const payload = await response.json() as PresensiFeed
        if (!Array.isArray(payload.summary?.employees) || !Array.isArray(payload.summary?.destinations)) throw new Error()
        setCatalog({ employees: payload.summary.employees, destinations: payload.summary.destinations })
      }
    } catch {
      setCatalogError(true)
      catalogRequested.current = false
    } finally { setCatalogLoading(false) }
  }
  const retry = () => { catalogRequested.current = false; void loadRecords() }
  const exportRecords = async () => {
    let all: PresensiRecord[]
    if (localProjects) all = localRecords
    else {
      const params = new URLSearchParams({ destination, period, limit: String(PAGE_SIZE), offset: '0', export: '1' })
      if (settledSearch) params.set('search', settledSearch)
      if (employeeFilter) params.set('employee_id', employeeFilter)
      if (destinationFilter) params.set('destination_id', destinationFilter)
      if (period === 'range' && fromDate) params.set('from', fromDate)
      if (period === 'range' && toDate) params.set('to', toDate)
      const response = await fetch(`/admin/api/presensi-all.php?${params}`, { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(60_000) })
      if (!response.ok) throw new Error('Data untuk diunduh belum bisa diambil. Coba lagi.')
      const payload = await response.json() as PresensiFeed
      if (payload.version !== 'presensi.admin.feed.v1' || !Array.isArray(payload.records) || payload.pagination.next_offset !== null
        || payload.records.length !== payload.summary.total) throw new Error('Data untuk diunduh belum lengkap. Coba lagi.')
      all = payload.records
    }
    return all.filter(row => view === 'all' || row.status === view)
  }

  return <section ref={panel} className="project-presensi-panel global-presensi-workspace" aria-label="Presensi seluruh pegawai" aria-busy={loading || loadingMore}>
    <div className="presensi-panel-actions">
      <span role="status" aria-live="polite">{loading ? 'Memuat data…' : loadingMore ? 'Memuat data berikutnya…' : error ? 'Pembaruan gagal' : localProjects ? 'Data contoh lokal' : 'Data presensi terbaru'}</span>
      <div className="presensi-top-buttons">
        <button type="button" className="secondary-button" onClick={() => setOfficeQrOpen(true)}><QrCode size={16} /> QR Kantor</button>
        <RefreshButton label="Perbarui presensi" loading={loading || loadingMore} onClick={retry} />
      </div>
    </div>
    {officeQrOpen && <ProjectPresensiQrDialog projectName="Kantor" onClose={() => setOfficeQrOpen(false)} />}
    {error && <div className="project-detail-empty presensi-error" role="alert">
      <strong>Presensi belum bisa dimuat.</strong>
      <span>Cek internet, lalu coba lagi.</span>
      <button type="button" className="secondary-button" onClick={retry} disabled={loading}>Coba lagi</button>
    </div>}
    {!loading && !error && <section className="attendance-totals" aria-label="Ringkasan presensi">
      <article><small>Total presensi</small><strong>{summary.total}</strong></article>
      <article><small>Sedang bekerja</small><strong className="positive">{summary.active}</strong></article>
      <article><small>Selesai</small><strong>{summary.completed}</strong></article>
      {typeof summary.people === 'number' && <article><small>Karyawan</small><strong>{summary.people}</strong></article>}
      {typeof summary.completed_minutes === 'number' && <article><small>Total jam kerja</small><strong>{Math.floor(summary.completed_minutes / 60)} jam {summary.completed_minutes % 60} menit</strong></article>}
    </section>}
    {!loading && !error && !!summary.destinations?.length && <details className="presensi-employee-summary"><summary>Rekap per tujuan</summary>
      <p>Hanya menghitung presensi yang sudah pulang.</p>
      <div className="presensi-summary-scroll"><table><thead><tr><th scope="col">Tujuan</th><th scope="col">Karyawan</th><th scope="col">Sesi</th><th scope="col">Total jam kerja</th></tr></thead>
        <tbody>{summary.destinations.map(item => <tr key={item.destination_type + ':' + item.destination_id}><th scope="row">{item.name}</th><td>{item.people}</td><td>{item.sessions}</td><td>{Math.floor(item.minutes / 60)} jam {item.minutes % 60} menit</td></tr>)}</tbody></table></div>
    </details>}
    {!loading && !error && !!summary.employees?.length && <details className="presensi-employee-summary"><summary>Rekap per karyawan</summary>
      <p>Hanya menghitung presensi yang sudah pulang.</p>
      <div className="presensi-summary-scroll"><table><thead><tr><th scope="col">Karyawan</th><th scope="col">Hari</th><th scope="col">Tujuan</th><th scope="col">Sesi</th><th scope="col">Total jam kerja</th></tr></thead>
        <tbody>{summary.employees.map(item => <tr key={item.id}><th scope="row">{item.name}</th><td>{item.days}</td><td>{item.destinations}</td><td>{item.sessions}</td><td>{Math.floor(item.minutes / 60)} jam {item.minutes % 60} menit</td></tr>)}</tbody></table></div>
    </details>}
    <section className="workspace-filters project-detail-filter presensi-filters" aria-label="Filter presensi">
      <label className="command-search"><Search size={17} /><input aria-label="Cari pegawai atau tujuan" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Cari pegawai atau tujuan" /></label>
      <label className="presensi-select-filter"><span>Tujuan</span><select aria-label="Tujuan presensi" value={destination} onChange={(event) => setDestination(event.target.value as DestinationFilter)}>
        <option value="all">Semua tujuan</option><option value="office">Kantor</option><option value="project">Project</option>
      </select></label>
      <label className="presensi-select-filter"><span>Karyawan</span><select aria-label="Filter karyawan" value={employeeFilter} onFocus={() => void loadCatalog()} onChange={event => setEmployeeFilter(event.target.value)}>
        <option value="">Semua karyawan</option>{historyTarget && employeeFilter === historyTarget.id && !catalog?.employees.some(row => row.id === historyTarget.id) && <option value={historyTarget.id}>{historyTarget.name}</option>}{catalog?.employees.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
      </select></label>
      <label className="presensi-select-filter"><span>Project atau Kantor</span><select aria-label="Pilih Project atau Kantor" value={destinationFilter} onFocus={() => void loadCatalog()} onChange={event => setDestinationFilter(event.target.value)}>
        <option value="">Semua tujuan</option>{catalog?.destinations.map(row => <option key={row.destination_id} value={row.destination_id}>{row.name}</option>)}
      </select></label>
      <label className="presensi-select-filter"><span>Periode</span><select aria-label="Rentang tanggal presensi" value={period} onChange={(event) => setPeriod(event.target.value as PeriodFilter)}>
        <option value="today">Hari ini + yang belum pulang</option><option value="all">Semua riwayat</option><option value="range">Pilih tanggal</option>
      </select></label>
      {period === 'range' && <><label className="presensi-date-filter">Mulai<input type="date" aria-label="Tanggal mulai presensi" value={fromDate} max={toDate || undefined} onChange={event => setFromDate(event.target.value)} /></label><label className="presensi-date-filter">Sampai<input type="date" aria-label="Tanggal akhir presensi" value={toDate} min={fromDate || undefined} onChange={event => setToDate(event.target.value)} /></label></>}
      {catalogLoading && <span role="status">Memuat pilihan…</span>}
      {catalogError && <span role="alert">Pilihan belum bisa dimuat. Klik filternya sekali lagi.</span>}

    </section>
    <PresensiExportActions
      scope={`${destinationFilter ? catalog?.destinations.find(row => row.destination_id === destinationFilter)?.name || 'Tujuan terpilih' : destination === 'all' ? 'Semua tujuan' : destination === 'office' ? 'Kantor' : 'Semua Project'}${employeeFilter ? ' · ' + (catalog?.employees.find(row => row.id === employeeFilter)?.name || (historyTarget?.id === employeeFilter ? historyTarget.name : 'Karyawan terpilih')) : ''} · ${period === 'range' ? `${fromDate || 'awal'} sampai ${toDate || 'sekarang'}` : period === 'today' ? 'Hari ini dan sesi aktif' : 'Semua riwayat'} · ${view === 'active' ? 'Sesi berjalan' : view === 'completed' ? 'Sesi selesai' : 'Semua status'}${settledSearch ? ' · Pencarian: ' + settledSearch : ''} · WIB`}
      disabledReason={view === 'review' ? 'Untuk mengunduh, pilih Semua, Belum pulang, atau Selesai.' : loading || loadingMore || error || search.trim() !== settledSearch ? 'Tunggu datanya selesai dimuat.' : undefined}
      getRecords={exportRecords}
    />
    {loading && !records.length ? <div className="project-detail-empty" role="status" aria-live="polite"><strong>Memuat data presensi…</strong><span>Sebentar, data terbaru sedang diambil.</span></div>
      : records.length ? <>
        <PresensiRecords records={records} total={summary.total} view={view} setView={setView} deleteBusyId={deleteBusy} onDelete={csrfToken ? (record) => { if (deleteBusy !== record.id) setDeleteTarget(record) } : undefined} />
        {nextOffset !== null && <div className="presensi-load-more"><button type="button" className="secondary-button" onClick={() => { void loadRecords(nextOffset, true) }} disabled={loadingMore}>{loadingMore ? 'Memuat…' : `Muat berikutnya · ${Math.max(0, summary.total - records.length)} tersisa`}</button></div>}
      </>
      : !error && <div className="project-detail-empty"><strong>{search.trim() ? 'Tidak ada presensi yang cocok.' : 'Belum ada presensi.'}</strong><span>{search.trim() ? 'Coba nama pegawai atau tujuan lain.' : 'Coba ganti tanggal atau tujuannya.'}</span>{search.trim() && <button type="button" className="secondary-button" onClick={() => setSearch('')}>Hapus pencarian</button>}</div>}
    {deleteTarget && csrfToken && <DeleteConfirmationDialog
      confirmation={{
        title: 'Hapus presensi ini?',
        description: 'Pastikan ini presensi yang mau dihapus.',
        details: [
          { label: 'Karyawan', value: deleteTarget.employee_name },
          { label: 'Tanggal', value: DELETE_DATE.format(new Date(deleteTarget.check_in.occurred_at)) },
          { label: 'Tujuan', value: deleteTarget.destination_name ?? deleteTarget.project_name ?? 'Kantor' },
        ],
        consequence: 'Presensi yang dihapus tidak bisa dikembalikan.',
        confirmLabel: 'Hapus presensi',
        busyLabel: 'Menghapus…',
        onConfirm: () => deletePresensi(deleteTarget),
      }}
      onClose={() => setDeleteTarget(null)}
    />}
  </section>
}
