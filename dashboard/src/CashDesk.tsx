import { useEffect, useMemo, useState } from 'react'
import { ArrowDownLeft, ArrowRight, ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, Search } from 'lucide-react'
import { transactionCash, type FinanceWorkspace, type FinanceTransaction } from './financeWorkspace'
import { dateLabel, IDR } from './financeView'
import { cashMonths, groupMovement } from './dashboardCash'
import ProjectBrandMark from './ProjectBrandMark'

const money = (value: number) => IDR.format(value)
const tone = (value: number) => value < 0 ? 'negative' : value > 0 ? 'positive' : ''
const compact = new Intl.NumberFormat('id-ID', { notation: 'compact', maximumFractionDigits: 1 })
const pageSize = 6
const CASH_DESK_VIEW_KEY = 'hollawall-cash-desk-view-v1'
type CashDeskView = { month?: string; unit?: string; query?: string; order?: 'expense' | 'income' | 'net' }

function storedCashDeskView(): CashDeskView {
  try {
    const value = JSON.parse(sessionStorage.getItem(CASH_DESK_VIEW_KEY) ?? '{}')
    return value && typeof value === 'object' ? value as CashDeskView : {}
  } catch { return {} }
}

function Entries({ rows }: { rows: FinanceTransaction[] }) {
  const [limit, setLimit] = useState(pageSize)
  const ordered = [...rows].sort((a, b) => b.date.localeCompare(a.date))
  return <div className="desk-entries">
    {ordered.slice(0, limit).map(row => {
      const { income, expense } = transactionCash(row)
      return <div key={row.id}>
        <time dateTime={row.date}>{dateLabel(row.date)}</time>
        <span>{row.notes || row.category || 'Transaksi'}<small>{row.wallet}{!!row.admin_fee && <> · Biaya admin {money(row.admin_fee)}</>}</small></span>
        <strong className={tone(income - expense)}>{money(income - expense)}</strong>
      </div>
    })}
    {limit < rows.length && <button onClick={() => setLimit(limit + pageSize)}>Tampilkan lagi ({rows.length - limit})</button>}
  </div>
}

type Props = {
  workspace: FinanceWorkspace
  through: string
  consolidated?: number
  onProject: (id: string) => void
  onOffice: () => void
}

export default function CashDesk({ workspace, through, consolidated, onProject, onOffice }: Props) {
  const projects = useMemo(() => new Map(workspace.projects.map(project => [project.id, project])), [workspace.projects])
  const months = useMemo(() => cashMonths(workspace.transactions, through), [workspace.transactions, through])
  const [initialView] = useState(storedCashDeskView)
  const [month, selectMonth] = useState(() => initialView.month && months.some(item => item.key === initialView.month) ? initialView.month : '')
  const selected = months.find(item => item.key === month) ?? months[11]
  const maximum = Math.max(1, ...months.flatMap(item => [item.income, item.expense]))
  const units = groupMovement(selected.rows, row => row.scope === 'office' ? 'Operasional kantor' : row.company ?? projects.get(row.project_id ?? '')?.company ?? 'Tanpa unit')
    .sort((a, b) => Math.abs(b.net) - Math.abs(a.net))
  const [unit, selectUnit] = useState(() => initialView.unit && units.some(item => item.key === initialView.unit) ? initialView.unit : '')
  const [query, setQuery] = useState(() => typeof initialView.query === 'string' ? initialView.query : '')
  const [order, setOrder] = useState<'expense' | 'income' | 'net'>(() => ['expense', 'income', 'net'].includes(initialView.order ?? '') ? initialView.order! : 'expense')
  const [page, setPage] = useState(0)
  const [expanded, expand] = useState('')
  const active = units.find(item => item.key === unit)
  useEffect(() => {
    try { sessionStorage.setItem(CASH_DESK_VIEW_KEY, JSON.stringify({ month: selected.key, unit: active?.key ?? '', query, order })) } catch { /* Keep view state in memory when storage is unavailable. */ }
  }, [active?.key, order, query, selected.key])
  const rows = active?.rows ?? selected.rows
  const search = query.trim().toLocaleLowerCase('id-ID')
  const groups = groupMovement(rows, row => row.scope === 'office' ? 'office' : 'p:' + (row.project_id ?? ''))
    .map(group => {
      const project = projects.get(group.key.slice(2))
      const name = group.key === 'office' ? 'Operasional kantor' : project?.name ?? 'Project tidak ditemukan'
      return { ...group, project, name }
    })
    .filter(group => !search || [group.name, group.project?.client, group.project?.company].join(' ').toLocaleLowerCase('id-ID').includes(search))
    .sort((a, b) => order === 'net' ? a.net - b.net : b[order] - a[order])
  const pages = Math.max(1, Math.ceil(groups.length / pageSize))
  const current = Math.min(page, pages - 1)
  const resetList = () => { setPage(0); expand('') }
  const changeMonth = (key: string) => { selectMonth(key); selectUnit(''); setQuery(''); resetList() }
  const changeUnit = (key: string) => { selectUnit(key); setQuery(''); resetList() }
  const latest = selected.key === through.slice(0, 7)
  const index = months.indexOf(selected)
  const monthEnd = latest ? through : selected.rows.reduce((date, row) => row.date > date ? row.date : date, '')

  return <section className="cash-desk" aria-label="Arus kas bulanan">
    <div className="cash-statement">
      <header>
        <h2>Uang masuk dan keluar</h2>
          <div className="desk-month">
            <button aria-label="Bulan sebelumnya" disabled={!index} onClick={() => changeMonth(months[index - 1].key)}><ChevronLeft size={17} /></button>
            <select aria-label="Pilih bulan" value={selected.key} onChange={e => changeMonth(e.target.value)}>
              {months.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
            </select>
            <button aria-label="Bulan berikutnya" disabled={latest} onClick={() => changeMonth(months[index + 1].key)}><ChevronRight size={17} /></button>
          </div>
      </header>
      <div className="cash-figures" aria-live="polite">
        <div><span>Arus bersih · {selected.label}</span><strong className={tone(selected.net)}>{money(selected.net)}</strong></div>
        <div><span><ArrowDownLeft size={16} />Pemasukan</span><strong>{money(selected.income)}</strong></div>
        <div><span><ArrowUpRight size={16} />Pengeluaran</span><strong>{money(selected.expense)}</strong></div>
        {consolidated !== undefined && <div><span>Total kas · semua waktu</span><strong>{money(consolidated)}</strong></div>}
      </div>
    </div>
    <div className="cash-analysis">
      <aside className="desk-summary">
        <section className="desk-flow" aria-label="Tren kas 12 bulan">
          <header><h2>12 bulan terakhir</h2><small className="plot-key"><span>Masuk</span><span>Keluar</span></small></header>
        <div className="desk-plot" role="group" aria-label="Klik bulan di grafik">
          <div aria-hidden="true">{[1, .5, 0].map(n => <small key={n}>{compact.format(maximum * n)}</small>)}</div>
          {months.map(item => <button key={item.key} aria-pressed={item === selected}
            aria-label={item.label + ', masuk ' + money(item.income) + ', keluar ' + money(item.expense)}
            title={item.label + ' · Masuk ' + money(item.income) + ' · Keluar ' + money(item.expense)}
            onClick={() => changeMonth(item.key)}>
            <span><i style={{ height: (item.income / maximum * 100) + '%' }} /><i style={{ height: (item.expense / maximum * 100) + '%' }} /></span>
            <small>{item.label.slice(0, 3)}</small>
          </button>)}
        </div>
        </section>
      <section className="desk-units" aria-label="Rincian per unit">
        <header><h2>Per unit</h2><small>{selected.label}</small></header>
        {units.map(item => <button key={item.key} aria-pressed={item === active} onClick={() => changeUnit(item === active ? '' : item.key)}>
          <span className="desk-company"><ProjectBrandMark company={item.key} />{item.key}</span>
          <strong className={tone(item.net)}>{money(item.net)}</strong>
        </button>)}
        {!units.length && <p>Belum ada transaksi bulan ini.</p>}
        <footer><span>{selected.rows.length} transaksi</span>{monthEnd && <span>Terakhir {dateLabel(monthEnd)}</span>}</footer>
      </section>
      </aside>
    <section className="desk-detail" aria-label="Rincian arus kas">
      <header>
        <div><h2>{active?.key ?? 'Semua unit'} · {selected.label}</h2>
          {active && <button onClick={() => changeUnit('')}>Lihat semua unit</button>}</div>
        <div className="desk-tools">
          <select className="desk-unit-select" aria-label="Pilih unit" value={active?.key ?? ''} onChange={e => changeUnit(e.target.value)}>
            <option value="">Semua unit</option>
            {units.map(item => <option value={item.key} key={item.key}>{item.key}</option>)}
          </select>
          <label><Search size={16} /><input type="search" aria-label="Cari project atau klien" placeholder="Cari project" value={query} onChange={e => { setQuery(e.target.value); resetList() }} /></label>
          <select aria-label="Urutkan rincian kas" value={order} onChange={e => { setOrder(e.target.value as typeof order); resetList() }}>
            <option value="expense">Keluar terbesar</option><option value="income">Masuk terbesar</option><option value="net">Selisih terkecil</option>
          </select>
        </div>
      </header>
      <div className="desk-row desk-columns"><span>Project / operasional</span><span>Masuk</span><span>Keluar</span><span>Arus bersih</span></div>
      {groups.slice(current * pageSize, (current + 1) * pageSize).map(group => {
        const open = expanded === group.key
        return <article key={group.key}>
          <button className="desk-row" aria-expanded={open} onClick={() => expand(open ? '' : group.key)}>
            <span><ChevronDown size={16} /><span>{group.name}<small>{group.project && group.project.company + ' · '}{group.rows.length} transaksi</small></span></span>
            <span>{money(group.income)}</span><span>{money(group.expense)}</span><strong className={tone(group.net)}>{money(group.net)}</strong>
          </button>
          {open && <div className="desk-open">
            <Entries rows={group.rows} />
            {group.project && <button onClick={() => onProject(group.project!.id)}>Buka project <ArrowRight size={15} /></button>}
            {group.key === 'office' && <button onClick={onOffice}>Buka operasional kantor <ArrowRight size={15} /></button>}
          </div>}
        </article>
      })}
      {!groups.length && <p>{search ? 'Project atau klien tidak ditemukan.' : 'Tidak ada transaksi. Coba bulan lain.'}</p>}
      {pages > 1 && <footer>
        <span>{groups.length} hasil · Halaman {current + 1} dari {pages}</span>
        <button disabled={!current} onClick={() => { expand(''); setPage(current - 1) }}>Sebelumnya</button>
        <button disabled={current >= pages - 1} onClick={() => { expand(''); setPage(current + 1) }}>Berikutnya</button>
      </footer>}
    </section>
    </div>
  </section>
}
