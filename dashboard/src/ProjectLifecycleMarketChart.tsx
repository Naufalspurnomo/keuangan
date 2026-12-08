import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react'

import { type CompanyId, type FinanceProject, type FinanceTransaction } from './financeWorkspace'
import { dateLabel, IDR, projectStatusLabel } from './financeView'
import { visibleProjectStatus } from './projectStatus'

const DAY = 86_400_000
const BASE_COLUMN = 132
const AXIS_WIDTH = 74
const MIN_ZOOM = .8
const MAX_ZOOM = 1.8
const MARKET_COMPANIES: CompanyId[] = ['Holla', 'Hojja', 'Texturin Bali', 'Texturin Surabaya']
type CompanyView = 'all' | CompanyId

const companyCopy: Record<CompanyId, string> = {
  Holla: 'Produksi mural & aktivasi',
  Hojja: 'Produksi Hojja',
  'Texturin Bali': 'Tekstur & finishing Bali',
  'Texturin Surabaya': 'Tekstur & finishing Surabaya',
}

function parseDate(value: string | null | undefined) {
  if (!value) return null
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!match) return null
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return date.getFullYear() === Number(match[1]) && date.getMonth() === Number(match[2]) - 1 && date.getDate() === Number(match[3]) ? date : null
}

function isoDate(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function calendarDay(date: Date) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY
}

function age(project: FinanceProject, asOf: Date) {
  const start = parseDate(project.started_on) ?? asOf
  const end = project.completed_on ? (parseDate(project.completed_on) ?? asOf) : asOf
  return Math.max(0, calendarDay(end) - calendarDay(start))
}

export type ProjectAgeBand = 'new' | 'steady' | 'watch' | 'late' | 'overdue'

export function ageBand(days: number): ProjectAgeBand {
  if (days <= 14) return 'new'
  if (days <= 30) return 'steady'
  if (days <= 60) return 'watch'
  if (days <= 90) return 'late'
  return 'overdue'
}

const AGE_COLORS: Record<ProjectAgeBand, string> = {
  new: '#117642',
  steady: '#10766f',
  watch: '#806006',
  late: '#98470c',
  overdue: '#a9363c',
}

const STATUS_MARK: Record<FinanceProject['status'], string> = {
  planned: '○',
  active: '●',
  completed: '✓',
  cancelled: '×',
}

function projectNameParts(name: string) {
  const separator = [' — ', ' · '].find((candidate) => name.includes(candidate))
  if (!separator) return { primary: name, context: '' }
  const [primary, ...context] = name.split(separator)
  return { primary, context: context.join(separator) }
}

function yearModel(year: number, asOf: Date) {
  const start = new Date(year, 0, 1)
  const end = new Date(year, 11, 31)
  const span = Math.max(1, calendarDay(end) - calendarDay(start))
  const clip = (date: Date) => new Date(Math.max(start.getTime(), Math.min(end.getTime(), date.getTime())))
  const positionFor = (value: string | null | undefined, fallback = asOf) => ((calendarDay(end) - calendarDay(clip(parseDate(value) ?? fallback))) / span) * 100
  const months = Array.from({ length: 12 }, (_, offset) => {
    const index = 11 - offset
    const date = new Date(year, index + 1, 0)
    return {
      key: `${year}-${index}`,
      label: new Intl.DateTimeFormat('id-ID', { month: 'short' }).format(date).toLocaleUpperCase('id-ID'),
      position: positionFor(isoDate(date)),
    }
  })
  return { months, positionFor }
}

type ProjectDatum = {
  project: FinanceProject
  rows: FinanceTransaction[]
  days: number
  firstActivity?: string
  lastActivity?: string
  income: number
  expense: number
  startPosition: number
  candleTop: number
  candleSpan: number
  activityTop: number
  activitySpan: number
}

type CompanyGroup = {
  company: CompanyId
  projects: ProjectDatum[]
  active: number
  completed: number
}

export default function ProjectLifecycleMarketChart({ projects, transactions, year, asOf, onOpen, onQuickComplete }: {
  projects: FinanceProject[]
  transactions: FinanceTransaction[]
  year: number
  asOf: Date
  onOpen: (project: FinanceProject) => void
  onQuickComplete?: (project: FinanceProject) => void
}) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const drag = useRef({ active: false, moved: false, pointerId: 0, x: 0, left: 0, lastX: 0, lastAt: 0, velocityX: 0 })
  const momentumFrame = useRef<number | null>(null)
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const pinchDistance = useRef<number | null>(null)
  const zoomAnchor = useRef<{ x: number; ratio: number } | null>(null)
  const zoomRef = useRef(1)
  const [zoom, setZoom] = useState(1)
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null)
  const [companyView, setCompanyView] = useState<CompanyView>('all')
  const model = useMemo(() => yearModel(year, asOf), [asOf, year])
  const rowsByProject = useMemo(() => {
    const result = new Map<string, FinanceTransaction[]>()
    transactions.forEach((row) => {
      if (!row.project_id) return
      const current = result.get(row.project_id) ?? []
      current.push(row)
      result.set(row.project_id, current)
    })
    result.forEach((rows) => rows.sort((left, right) => left.date.localeCompare(right.date)))
    return result
  }, [transactions])
  const groups = useMemo<CompanyGroup[]>(() => MARKET_COMPANIES.map((company) => {
    const ordered = projects
      .map((project) => ({ ...project, status: visibleProjectStatus(project.status) }))
      .filter((project) => project.company === company)
      .sort((left, right) => left.started_on.localeCompare(right.started_on) || left.name.localeCompare(right.name, 'id-ID'))
      .map((project): ProjectDatum => {
        const rows = rowsByProject.get(project.id) ?? []
        const firstActivity = rows.at(0)?.date
        const lastActivity = rows.at(-1)?.date
        const end = project.status === 'completed'
          ? (parseDate(project.completed_on) ?? asOf)
          : project.status === 'cancelled'
            ? (parseDate(project.started_on) ?? asOf)
            : asOf
        const startPosition = model.positionFor(project.started_on)
        const endPosition = model.positionFor(isoDate(end))
        const activityStart = model.positionFor(firstActivity, parseDate(project.started_on) ?? asOf)
        const activityEnd = model.positionFor(lastActivity, end)
        return {
          project,
          rows,
          days: age(project, asOf),
          firstActivity,
          lastActivity,
          income: rows.filter((row) => row.direction === 'income').reduce((sum, row) => sum + row.amount, 0),
          expense: rows.filter((row) => row.direction === 'expense').reduce((sum, row) => sum + row.amount, 0),
          startPosition,
          candleTop: Math.min(startPosition, endPosition),
          candleSpan: project.status === 'cancelled' ? 1.6 : Math.max(1.6, Math.abs(startPosition - endPosition)),
          activityTop: Math.min(activityStart, activityEnd),
          activitySpan: Math.max(1, Math.abs(activityStart - activityEnd)),
        }
      })
    return {
      company,
      projects: ordered,
      active: ordered.filter(({ project }) => project.status === 'active').length,
      completed: ordered.filter(({ project }) => project.status === 'completed').length,
    }
  }), [asOf, model, projects, rowsByProject])
  const visibleGroups = companyView === 'all' ? [] : groups.filter((group) => group.company === companyView)
  const selected = groups.flatMap((group) => group.projects).find(({ project }) => project.id === selectedProjectId) ?? null
  const active = projects.filter((project) => visibleProjectStatus(project.status) === 'active').length
  const columnCount = visibleGroups.reduce((total, group) => total + Math.max(group.projects.length, 1), 0)
  const chartWidth = AXIS_WIDTH + Math.max(3, columnCount) * BASE_COLUMN * zoom

  const stopMomentum = () => {
    if (momentumFrame.current == null) return
    cancelAnimationFrame(momentumFrame.current)
    momentumFrame.current = null
  }
  const latest = () => {
    stopMomentum()
    const viewport = viewportRef.current
    if (viewport) viewport.scrollLeft = Math.max(0, viewport.scrollWidth - viewport.clientWidth)
  }
  const setBoundedZoom = (next: number, clientX?: number) => {
    const viewport = viewportRef.current
    const bounded = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, next))
    if (Math.abs(bounded - zoomRef.current) < .001) return false
    if (viewport) {
      const rect = viewport.getBoundingClientRect()
      const x = clientX == null ? viewport.clientWidth / 2 : Math.max(0, Math.min(viewport.clientWidth, clientX - rect.left))
      zoomAnchor.current = { x, ratio: (viewport.scrollLeft + x) / Math.max(1, viewport.scrollWidth) }
    }
    zoomRef.current = bounded
    setZoom(bounded)
    return true
  }
  const fitYear = () => {
    stopMomentum()
    zoomAnchor.current = null
    zoomRef.current = 1
    setZoom(1)
    requestAnimationFrame(latest)
  }

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    const anchor = zoomAnchor.current
    if (!viewport || !anchor) return
    viewport.scrollLeft = anchor.ratio * viewport.scrollWidth - anchor.x
    zoomAnchor.current = null
  }, [zoom])
  useEffect(() => {
    const frame = requestAnimationFrame(latest)
    return () => cancelAnimationFrame(frame)
  }, [companyView, year])
  useEffect(() => () => stopMomentum(), [])
  useEffect(() => {
    if (selected && selected.project.company === companyView) return
    setSelectedProjectId(null)
  }, [companyView, selected])
  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const handleWheel = (event: WheelEvent) => {
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? viewport.clientWidth : 1
      const deltaX = event.deltaX * unit
      const deltaY = event.deltaY * unit
      if (!deltaX && !deltaY) return
      if (event.shiftKey || Math.abs(deltaX) > Math.abs(deltaY)) {
        event.preventDefault()
        event.stopPropagation()
        viewport.scrollLeft += deltaX || deltaY
        return
      }
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      event.stopPropagation()
      setBoundedZoom(zoomRef.current * Math.exp(-deltaY * .0014), event.clientX)
    }
    viewport.addEventListener('wheel', handleWheel, { passive: false })
    return () => viewport.removeEventListener('wheel', handleWheel)
  }, [companyView])

  const startPointer = (event: ReactPointerEvent<HTMLDivElement>) => {
    stopMomentum()
    drag.current.moved = false
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    if (pointers.current.size === 2) {
      const [first, second] = [...pointers.current.values()]
      pinchDistance.current = Math.hypot(second.x - first.x, second.y - first.y)
      drag.current.active = false
      drag.current.moved = true
      return
    }
    if (event.pointerType === 'mouse' && event.button !== 0) return
    const viewport = viewportRef.current
    if (!viewport) return
    drag.current = { active: true, moved: false, pointerId: event.pointerId, x: event.clientX, left: viewport.scrollLeft, lastX: event.clientX, lastAt: performance.now(), velocityX: 0 }
    viewport.classList.add('is-panning')
  }
  const movePointer = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(event.pointerId)) return
    if (event.pointerType === 'touch') event.preventDefault()
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    if (pointers.current.size === 2) {
      const [first, second] = [...pointers.current.values()]
      const distance = Math.hypot(second.x - first.x, second.y - first.y)
      if (pinchDistance.current) setBoundedZoom(zoomRef.current * (distance / pinchDistance.current), (first.x + second.x) / 2)
      pinchDistance.current = distance
      return
    }
    if (!drag.current.active || drag.current.pointerId !== event.pointerId || !viewportRef.current) return
    const dx = event.clientX - drag.current.x
    if (Math.abs(dx) > 5) {
      drag.current.moved = true
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.setPointerCapture(event.pointerId)
    }
    viewportRef.current.scrollLeft = drag.current.left - dx
    const now = performance.now()
    const elapsed = Math.max(8, now - drag.current.lastAt)
    const sample = (drag.current.lastX - event.clientX) / elapsed
    drag.current.velocityX = drag.current.velocityX * .55 + sample * .45
    drag.current.lastX = event.clientX
    drag.current.lastAt = now
  }
  const stopPointer = (event: ReactPointerEvent<HTMLDivElement>) => {
    pointers.current.delete(event.pointerId)
    pinchDistance.current = null
    if (drag.current.pointerId === event.pointerId) drag.current.active = false
    viewportRef.current?.classList.remove('is-panning')
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    const viewport = viewportRef.current
    if (!viewport || !drag.current.moved || pointers.current.size || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    let velocity = Math.max(-2.2, Math.min(2.2, drag.current.velocityX))
    let lastAt = performance.now()
    const glide = (now: number) => {
      const elapsed = Math.min(32, now - lastAt)
      lastAt = now
      const before = viewport.scrollLeft
      viewport.scrollLeft += velocity * elapsed
      if (Math.abs(viewport.scrollLeft - before) < .1 && Math.abs(velocity) > .03) velocity = 0
      else velocity *= Math.pow(.91, elapsed / 16)
      if (Math.abs(velocity) < .025) { momentumFrame.current = null; return }
      momentumFrame.current = requestAnimationFrame(glide)
    }
    if (Math.abs(velocity) >= .08) momentumFrame.current = requestAnimationFrame(glide)
  }

  const chooseCompany = (view: CompanyView) => {
    setCompanyView(view)
    setSelectedProjectId(null)
    zoomRef.current = 1
    setZoom(1)
  }

  return <section className="project-market-report" aria-label={`Lifecycle Project ${year}`}>
    <header className="project-market-report-head">
      <div><h3>Umur dan status Project</h3><p>Lihat beban tiap perusahaan dahulu, lalu buka satu timeline untuk membaca Project tanpa berebut konteks.</p></div>
      <strong>{active} / {projects.length} aktif</strong>
    </header>

    <div className="project-market-company-control">
      <nav className="project-market-company-tabs" aria-label="Pilih perusahaan timeline">
        <button type="button" className={companyView === 'all' ? 'is-active' : ''} aria-current={companyView === 'all' ? 'page' : undefined} onClick={() => chooseCompany('all')}>Semua perusahaan</button>
        {groups.map((group) => <button type="button" key={group.company} className={companyView === group.company ? 'is-active' : ''} aria-pressed={companyView === group.company} onClick={() => chooseCompany(group.company)}><span>{group.company}</span><small>{group.active} aktif</small></button>)}
      </nav>
      <label className="market-company-select">Tampilan portfolio<select aria-label="Perusahaan grafik" value={companyView} onChange={(event) => chooseCompany(event.target.value as CompanyView)}><option value="all">Semua perusahaan</option>{MARKET_COMPANIES.map((company) => <option key={company} value={company}>{company}</option>)}</select></label>
    </div>

    {companyView === 'all' ? <section className="project-market-overview" aria-label={`Ringkasan portfolio ${year}`}>
      <header><strong>Pilih perusahaan untuk membuka timeline</strong><span>Ringkasan ini menunjukkan beban kerja, bukan empat grafik sekaligus.</span></header>
      <div>{groups.map((group) => {
        const oldestActive = group.projects.find(({ project }) => project.status === 'active')
        return <button type="button" data-company-summary={group.company} key={group.company} onClick={() => chooseCompany(group.company)} aria-label={`Lihat timeline ${group.company}`}>
          <span className="project-market-overview-title"><span><strong>{group.company}</strong><small>{companyCopy[group.company]}</small></span><i aria-hidden="true">↗</i></span>
          <span className="project-market-overview-count"><b>{group.projects.length}</b><small>Project pada {year}</small></span>
          <span className="project-market-overview-status"><span><b>{group.active}</b> aktif</span><span><b>{group.completed}</b> selesai</span></span>
          <span className="project-market-overview-oldest"><small>{oldestActive ? 'Aktif paling lama' : 'Kondisi portfolio'}</small><strong>{oldestActive ? oldestActive.project.name : group.projects.length ? 'Tidak ada Project aktif' : 'Belum ada Project'}</strong>{oldestActive && <span>{oldestActive.days} hari</span>}</span>
        </button>
      })}</div>
    </section> : <>
      <div className="project-market-controls">
        <p><strong>Skala kolom {Math.round(zoom * 100)}%</strong><span>Seret mendatar untuk menelusuri Project. Klik satu Project untuk melihat rincian.</span></p>
        <div className="project-market-global-toolbar" role="group" aria-label="Kontrol timeline Project">
          <button type="button" onClick={() => setBoundedZoom(zoomRef.current / 1.2)} aria-label="Perkecil timeline">−</button>
          <button type="button" onClick={() => setBoundedZoom(zoomRef.current * 1.2)} aria-label="Perbesar timeline">+</button>
          <button type="button" onClick={fitYear}>Pas tahun</button>
          <button type="button" onClick={latest}>Terbaru</button>
        </div>
      </div>

      <div className="project-market-canvas">
        <div ref={viewportRef} className="project-market-viewport" role="region" aria-label={`Timeline lifecycle Project ${year} ${companyView}`} tabIndex={0} onPointerDown={startPointer} onPointerMove={movePointer} onPointerUp={stopPointer} onPointerCancel={stopPointer}>
          <div className="project-market-chart" style={{ '--market-width': `${chartWidth}px`, '--axis-width': `${AXIS_WIDTH}px`, '--market-column': `${BASE_COLUMN * zoom}px` } as CSSProperties}>
            <div className="project-market-axis" aria-hidden="true">
              <strong>{year}</strong>
              <span className="project-market-axis-heading">Project</span>
              <div className="project-market-axis-scale">
                {model.months.map((month) => <span className="project-market-month" key={month.key} style={{ '--month-position': `${month.position}%` } as CSSProperties}>{month.label}</span>)}
                {asOf.getFullYear() === year && <span className="project-market-snapshot-label" style={{ '--month-position': `${model.positionFor(isoDate(asOf))}%` } as CSSProperties}>Hari ini</span>}
              </div>
            </div>
            <div className="project-market-groups">
              {visibleGroups.map((group) => <section className="project-market-company" data-project-company={group.company} key={group.company} style={{ '--project-columns': Math.max(group.projects.length, 1) } as CSSProperties} aria-label={`Project ${group.company}`}>
                <header><div><strong>{group.company}</strong><span>{companyCopy[group.company]}</span></div><p><b>{group.active}</b> aktif · {group.completed} selesai · {group.projects.length} total</p></header>
                <div className="project-market-plot">
                  <div className="project-market-gridlines" aria-hidden="true">{model.months.map((month) => <i key={month.key} style={{ '--month-position': `${month.position}%` } as CSSProperties} />)}{asOf.getFullYear() === year && <b className="project-market-snapshot" style={{ '--month-position': `${model.positionFor(isoDate(asOf))}%` } as CSSProperties} />}</div>
                  {group.projects.length ? <div className="project-market-columns">{group.projects.map((datum, projectIndex) => {
                    const { project, days, rows, firstActivity, lastActivity, income, expense } = datum
                    const accessible = `${project.company}, ${projectStatusLabel(project.status)}, mulai ${dateLabel(project.started_on)}, ${project.status === 'completed' ? `selesai ${dateLabel(project.completed_on!)}` : project.status === 'cancelled' ? 'dibatalkan' : `snapshot ${dateLabel(isoDate(asOf))}`}, umur ${days} hari, transaksi pertama ${firstActivity ? dateLabel(firstActivity) : 'belum ada'}, transaksi terakhir ${lastActivity ? dateLabel(lastActivity) : 'belum ada'}, ${rows.length} transaksi, arus kas ${IDR.format(income - expense)}`
                    const labelColor = project.status === 'completed' ? 'var(--positive)' : project.status === 'cancelled' ? 'var(--negative)' : AGE_COLORS[ageBand(days)]
                    const nameParts = projectNameParts(project.name)
                    return <button type="button" key={project.id} data-project-id={project.id} data-project-candle={project.name} data-age-band={ageBand(days)} className={`project-market-candle is-${project.status}${selectedProjectId === project.id ? ' is-selected' : ''}`} style={{ '--candle-top': `${datum.candleTop}%`, '--candle-span': `${datum.candleSpan}%`, '--start-position': `${datum.startPosition}%`, '--activity-top': `${datum.activityTop}%`, '--activity-span': `${datum.activitySpan}%`, '--bar-color': project.status === 'cancelled' ? 'var(--negative)' : AGE_COLORS[ageBand(days)], '--label-color': labelColor } as CSSProperties} onPointerDown={() => { drag.current.moved = false }} onClick={() => { const moved = drag.current.moved; drag.current.moved = false; if (!moved) setSelectedProjectId(project.id) }} onDoubleClick={() => onOpen(project)} aria-label={`Pilih ${project.name}, ${accessible}`} aria-pressed={selectedProjectId === project.id} title={`${project.name} · ${accessible}`}>
                      <span className="project-market-project-label" data-full-name={project.name}>
                        <span className="project-market-project-meta" aria-hidden="true"><b>{String(projectIndex + 1).padStart(2, '0')}</b><small><i>{STATUS_MARK[project.status]}</i>{projectStatusLabel(project.status)}</small></span>
                        <strong><span className={`project-market-project-name${nameParts.context ? '' : ' is-whole'}`}>{nameParts.primary}</span>{nameParts.context && <><span className="project-market-project-separator"> — </span><span className="project-market-project-context">{nameParts.context}</span></>}</strong>
                      </span>
                      <span className="project-market-track" aria-hidden="true">{firstActivity && lastActivity && <span className="project-market-wick" />}<span className="project-market-body"><b>{project.status === 'cancelled' ? 'Batal' : `${days} hari`}</b></span>{project.status === 'completed' && <span className="project-market-completed">✓ Selesai</span>}<span className="project-market-start"><i /></span></span>
                    </button>
                  })}</div> : <div className="project-market-empty"><strong>Belum ada Project</strong><span>Tidak ada lifecycle {group.company} pada {year}.</span></div>}
                </div>
              </section>)}
            </div>
          </div>
        </div>
      </div>

    {selected && <aside className="project-market-selection" aria-live="polite" aria-label={`Project terpilih ${selected.project.name}`}>
      <div className="project-market-selection-title"><span>{selected.project.company}</span><h4>{selected.project.name}</h4><p>{projectStatusLabel(selected.project.status)} · {selected.days} hari · {selected.rows.length} transaksi</p></div>
      <dl>
        <div><dt>Periode</dt><dd>{dateLabel(selected.project.started_on)} — {selected.project.completed_on ? dateLabel(selected.project.completed_on) : dateLabel(isoDate(asOf))}</dd></div>
        <div><dt>Aktivitas transaksi</dt><dd>{selected.firstActivity ? `${dateLabel(selected.firstActivity)} — ${dateLabel(selected.lastActivity!)}` : 'Belum ada transaksi'}</dd></div>
        <div><dt>Arus kas bersih</dt><dd className={selected.income - selected.expense >= 0 ? 'positive' : 'negative'}>{IDR.format(selected.income - selected.expense)}</dd></div>
      </dl>
      <div className="project-market-selection-actions"><button type="button" className="secondary-button" onClick={() => onOpen(selected.project)}>Buka Project</button>{selected.project.status === 'active' && onQuickComplete && <button type="button" className="primary-button" onClick={() => onQuickComplete(selected.project)}>Selesaikan Project</button>}</div>
    </aside>}

    <footer className="project-market-legend" aria-label="Keterangan lifecycle Project">
      <div><span className="age-band-swatches" aria-hidden="true"><i /><i /><i /><i /><i /></span><p><strong>Umur Project</strong><small>0–14 · 15–30 · 31–60 · 61–90 · 91+ hari</small></p></div>
      <div><span className="activity-key" aria-hidden="true" /><p><strong>Rentang transaksi</strong><small>Transaksi pertama sampai transaksi terakhir</small></p></div>
      <div><span className="completed-key" aria-hidden="true">✓</span><p><strong>Project selesai</strong><small>End-cap menandai lifecycle yang telah ditutup</small></p></div>
    </footer></>}
  </section>
}