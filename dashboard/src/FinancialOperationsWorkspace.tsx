import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, Landmark, Search, WalletCards } from 'lucide-react'

import type { CashTrendPoint, WalletSnapshot } from './snapshot'
import type { Transaction } from './types'
import { cashIn, cashOut } from './transactionFlows'

const CASHFLOW_VIEW_KEY = 'hollawall-cashflow-view-v1'
const WALLET_VIEW_KEY = 'hollawall-wallet-view-v1'

function storedView<T>(key: string): Partial<T> {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? '{}')
    return value && typeof value === 'object' ? value as Partial<T> : {}
  } catch { return {} }
}

function storeView(key: string, value: object) {
  try { sessionStorage.setItem(key, JSON.stringify(value)) } catch { /* Keep view state in memory when storage is unavailable. */ }
}

const FinancialChart = lazy(() => import('./FinancialChart'))
const IDR = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 })
const PERIODS = [{ key: '30', label: '30 hari' }, { key: '90', label: '90 hari' }, { key: 'all', label: 'Semua data' }] as const

type PeriodKey = typeof PERIODS[number]['key']
type MovementScope = 'all' | 'external' | 'internal' | 'income' | 'expense'
type CashflowView = { period?: PeriodKey; company?: string; year?: string }
type WalletView = { selectedName?: string; query?: string; scope?: MovementScope }

function amount(value: number) { return `Rp ${IDR.format(value)}` }
function day(value: string) { return new Intl.DateTimeFormat('id-ID', { day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(`${value.slice(0, 10)}T12:00:00Z`)) }
function isInternal(row: Transaction) { return row.internal_movement === true || row.transfer_scope === 'internal' }
function signed(row: Transaction) { return cashIn(row) - cashOut(row) }
function latest(rows: Transaction[]) { return [...rows].sort((a, b) => b.transaction_date.localeCompare(a.transaction_date) || b.id - a.id) }
function recentMonths(rows: Transaction[], count = 6) {
  const anchor = latest(rows)[0]?.transaction_date
  if (!anchor) return []
  const date = new Date(`${anchor.slice(0, 7)}-01T00:00:00Z`)
  const cutoff = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - (count - 1), 1))
  const key = `${cutoff.getUTCFullYear()}-${String(cutoff.getUTCMonth() + 1).padStart(2, '0')}`
  return rows.filter((row) => row.transaction_date.slice(0, 7) >= key && row.transaction_date.slice(0, 7) <= anchor.slice(0, 7))
}
function walletCompanies(name: string) {
  if (name === 'CV HB') return 'Holla · Hojja'
  if (name === 'TX SBY') return 'Texturin Surabaya'
  if (name === 'TX Bali') return 'Texturin Bali'
  return 'Sumber dana'
}
function rangeLabel(rows: Transaction[]) {
  if (!rows.length) return 'tanpa transaksi'
  const dates = rows.map((row) => row.transaction_date.slice(0, 10)).sort()
  return `${day(dates[0])}–${day(dates[dates.length - 1])}`
}

function filterPeriod(rows: Transaction[], period: PeriodKey, dataThrough?: string | null) {
  if (period === 'all') return rows
  const anchor = new Date(`${(dataThrough || rows.reduce((max, row) => row.transaction_date > max ? row.transaction_date : max, '1970-01-01')).slice(0, 10)}T12:00:00Z`)
  const cutoff = new Date(anchor)
  cutoff.setUTCDate(cutoff.getUTCDate() - Number(period) + 1)
  return rows.filter((row) => new Date(`${row.transaction_date.slice(0, 10)}T12:00:00Z`) >= cutoff)
}

function trendFromRows(rows: Transaction[], dataThrough?: string | null): CashTrendPoint[] {
  const latest = (dataThrough || rows.reduce((max, row) => row.transaction_date > max ? row.transaction_date : max, '1970-01-01')).slice(0, 7)
  const anchor = new Date(`${latest}-01T00:00:00Z`)
  let balance = 0
  return Array.from({ length: 12 }, (_, index) => {
    const date = new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() - 11 + index, 1))
    const month = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`
    const net_movement = rows.filter((row) => row.transaction_date.startsWith(month)).reduce((sum, row) => sum + signed(row), 0)
    balance += net_movement
    return { month, balance, net_movement }
  })
}

function BalanceSheet({ wallets, internalOpen }: { wallets: WalletSnapshot[]; internalOpen: number }) {
  const cash = wallets.reduce((sum, wallet) => sum + wallet.balance, 0)
  const equity = cash - internalOpen
  return <section className="ops-ledger-section" aria-label="Neraca">
    <header><div><p className="eyebrow">POSISI KEUANGAN</p><h3>Neraca</h3></div><span>Realtime</span></header>
    <div className="ops-metric-strip">
      <article className="positive"><span><WalletCards size={15} />Kas &amp; Bank</span><strong>{amount(cash)}</strong></article>
      <article className="negative"><span><Landmark size={15} />Hutang Internal</span><strong>{amount(internalOpen)}</strong></article>
      <article className={equity >= 0 ? 'positive' : 'negative'}><span><ArrowLeftRight size={15} />Modal Bersih</span><strong>{amount(equity)}</strong></article>
    </div>
  </section>
}

function FlowMetrics({ rows, internalOpen }: { rows: Transaction[]; internalOpen: number | null }) {
  const inflow = rows.reduce((sum, row) => sum + cashIn(row), 0)
  const outflow = rows.reduce((sum, row) => sum + cashOut(row), 0)
  const net = inflow - outflow
  const metrics = [
    { label: 'Uang masuk', value: inflow, icon: ArrowDownLeft, tone: 'positive' },
    { label: 'Uang keluar', value: outflow, icon: ArrowUpRight, tone: 'negative' },
    { label: 'Selisih', value: net, icon: Landmark, tone: net >= 0 ? 'positive' : 'negative' },
    ...(internalOpen === null ? [] : [{ label: 'Hutang antar dompet', value: internalOpen, icon: ArrowLeftRight, tone: 'neutral' }]),
  ]
  return <div className="ops-metric-strip">
    {metrics.map(({ label, value, icon: Icon, tone }) => <article key={label} className={tone}>
      <span><Icon size={15} />{label}</span><strong>{amount(value)}</strong>
    </article>)}
  </div>
}

function MovementLedger({ rows, onOpenProject }: { rows: Transaction[]; onOpenProject?: (name: string) => void }) {
  const PAGE_SIZE = 8
  const [page, setPage] = useState(0)
  const ordered = latest(rows)
  const pages = Math.max(1, Math.ceil(ordered.length / PAGE_SIZE))
  const visible = ordered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
  if (!rows.length) return <div className="ops-empty"><strong>Belum ada transaksi</strong><span>Coba ganti periode atau unitnya.</span></div>
  return <><div className="ops-ledger">
    {visible.map((row) => <article key={row.id}>
      <time>{day(row.transaction_date)}</time>
      <div><strong>{row.notes || row.project || 'Transaksi umum'}</strong><span>{[row.company, row.wallet].filter((value, index, all) => value && all.indexOf(value) === index).join(' · ')}</span></div>
      {row.project && !['-', 'Operasional Kantor', 'Hutang internal'].includes(row.project) ? <button type="button" onClick={() => onOpenProject?.(row.project!)}>{row.project}</button> : <span>{isInternal(row) ? 'Hutang internal' : 'Tanpa Project'}</span>}
      <em className={row.transaction_type === 'Pemasukan' ? 'positive' : 'negative'}>{row.transaction_type === 'Pemasukan' ? '+' : '−'}{amount(row.amount)}</em>
      <small>{isInternal(row) ? 'Internal' : 'Eksternal'}</small>
    </article>)}
  </div>{pages > 1 && <nav className="ops-pagination" aria-label="Halaman mutasi"><button type="button" disabled={page === 0} onClick={() => setPage((value) => Math.max(0, value - 1))}>Sebelumnya</button><span>Halaman {page + 1} dari {pages} · {rows.length} transaksi</span><button type="button" disabled={page >= pages - 1} onClick={() => setPage((value) => Math.min(pages - 1, value + 1))}>Berikutnya</button></nav>}</>
}

export function CashflowWorkspace({ transactions, cashTrend, wallets = [], internalOpen = 0, dataThrough, onOpenProject }: { transactions: Transaction[]; cashTrend: CashTrendPoint[]; wallets?: WalletSnapshot[]; internalOpen?: number; dataThrough?: string | null; onOpenProject: (name: string) => void }) {
  const years = useMemo(() => [...new Set(transactions.map((row) => row.transaction_date.slice(0, 4)))].sort((a, b) => b.localeCompare(a)), [transactions])
  const companies = useMemo(() => [...new Set(transactions.filter((row) => !isInternal(row)).map((row) => row.company).filter(Boolean))].sort(), [transactions])
  const [initialView] = useState(() => storedView<CashflowView>(CASHFLOW_VIEW_KEY))
  const [period, setPeriod] = useState<PeriodKey>(() => PERIODS.some((item) => item.key === initialView.period) ? initialView.period! : '90')
  const [company, setCompany] = useState(() => initialView.company && ['Semua unit', ...companies].includes(initialView.company) ? initialView.company : 'Semua unit')
  const [year, setYear] = useState(() => initialView.year && ['all', ...years].includes(initialView.year) ? initialView.year : years[0] ?? 'all')
  useEffect(() => { storeView(CASHFLOW_VIEW_KEY, { period, company, year }) }, [company, period, year])
  const yearRows = useMemo(() => transactions.filter((row) => year === 'all' || row.transaction_date.startsWith(year)), [transactions, year])
  const activeDataThrough = yearRows.reduce((latest, row) => row.transaction_date > latest ? row.transaction_date : latest, '') || dataThrough
  const periodRows = useMemo(() => filterPeriod(yearRows, period, activeDataThrough), [yearRows, period, activeDataThrough])
  const scoped = useMemo(() => company === 'Semua unit' ? periodRows : periodRows.filter((row) => row.company === company), [periodRows, company])
  const operating = scoped.filter((row) => !isInternal(row))
  const activeTrend = period === 'all' && company === 'Semua unit' && year === 'all' ? cashTrend : trendFromRows(operating, activeDataThrough)
  const unitRows = useMemo(() => {
    const grouped = new Map<string, { incoming: number; outgoing: number; count: number }>()
    for (const row of scoped.filter((item) => !isInternal(item))) {
      const item = grouped.get(row.company) ?? { incoming: 0, outgoing: 0, count: 0 }
      item.incoming += cashIn(row)
      item.outgoing += cashOut(row)
      item.count += 1
      grouped.set(row.company, item)
    }
    return [...grouped].map(([name, value]) => ({ name, ...value, net: value.incoming - value.outgoing })).sort((a, b) => Math.abs(b.net) - Math.abs(a.net))
  }, [scoped])
  const inflow = operating.reduce((sum, row) => sum + cashIn(row), 0)
  const outflow = operating.reduce((sum, row) => sum + cashOut(row), 0)

  return <section className="financial-ops cashflow-workspace">
    <div className="ops-filter-block">
      <div className="ops-filter-row"><label>Tahun<select aria-label="Tahun arus kas" value={year} onChange={(event) => setYear(event.target.value)}><option value="all">Semua tahun</option>{years.map((item) => <option key={item} value={item}>{item}</option>)}</select></label><nav aria-label="Periode arus kas">{PERIODS.map((item) => <button type="button" className={period === item.key ? 'active' : ''} key={item.key} onClick={() => setPeriod(item.key)}>{item.label}</button>)}</nav></div>
      <div className="ops-asof"><span>Data sampai</span><strong>{dataThrough ? day(dataThrough) : '—'}</strong></div>
      <nav className="ops-unit-filters" aria-label="Perusahaan"><button type="button" className={company === 'Semua unit' ? 'active' : ''} onClick={() => setCompany('Semua unit')}>Semua perusahaan</button>{companies.map((name) => <button type="button" className={company === name ? 'active' : ''} key={name} onClick={() => setCompany(name)}>{name}</button>)}</nav>
      <p className="ops-scope">Menampilkan: <strong>{company}</strong> · {year === 'all' ? 'semua tahun' : year} · {rangeLabel(operating)}. Hutang antar dompet tidak dihitung di sini.</p>
    </div>
    <FlowMetrics rows={operating} internalOpen={internalOpen} />
    <BalanceSheet wallets={wallets} internalOpen={internalOpen} />
    <div className="ops-chart-duo">
      <article className="ops-chart-panel showcase-chart"><header><div><p className="eyebrow">POLA BULANAN</p><h3>Masuk dan keluar tiap bulan</h3></div><span>{operating.length.toLocaleString('id-ID')} transaksi</span></header><div className="ops-chart"><Suspense fallback={<div className="chart-skeleton" />}><FinancialChart kind="monthly" transactions={operating} /></Suspense></div></article>
      <article className="ops-chart-panel showcase-chart"><header><div><p className="eyebrow">TREN</p><h3>Tren arus kas</h3></div><span>12 bulan terakhir</span></header><div className="ops-chart"><Suspense fallback={<div className="chart-skeleton" />}><FinancialChart kind="cash" cashTrend={activeTrend} cashLabel="Arus kas" /></Suspense></div></article>
    </div>
    <div className="cashflow-insight-grid">
      <article className="ops-ratio-panel"><p className="eyebrow">PEMAKAIAN KAS</p><h3>{inflow > 0 ? `${((outflow / inflow) * 100).toLocaleString('id-ID', { maximumFractionDigits: 1 })}%` : '—'}</h3><span>dari pemasukan sudah terpakai</span><div><i style={{ width: `${Math.min(inflow > 0 ? (outflow / inflow) * 100 : 0, 100)}%` }} /></div><p>{inflow === 0 ? 'Belum ada pemasukan.' : outflow > inflow ? 'Uang keluar lebih besar dari uang masuk.' : 'Uang masuk masih cukup menutup uang keluar.'}</p></article>
      <section className="ops-unit-section"><header><div><p className="eyebrow">PER PERUSAHAAN</p><h3>Selisih per perusahaan</h3></div></header><div className="ops-unit-list">{unitRows.map((row) => <button type="button" key={row.name} onClick={() => setCompany(row.name)}><span><strong>{row.name}</strong><small>{row.count} transaksi</small></span><i><b style={{ width: `${Math.max(4, Math.min(Math.abs(row.net) / Math.max(...unitRows.map((item) => Math.abs(item.net)), 1) * 100, 100))}%` }} className={row.net >= 0 ? 'positive' : 'negative'} /></i><em className={row.net >= 0 ? 'positive' : 'negative'}>{amount(row.net)}</em></button>)}</div></section>
    </div>
    <section className="ops-ledger-section"><header><div><p className="eyebrow">MUTASI TERBARU</p><h3>Daftar transaksi</h3><p className="ops-ledger-scope">{company} · {year === 'all' ? 'semua tahun' : year} · {PERIODS.find((item) => item.key === period)?.label}</p></div><span>{scoped.length} transaksi</span></header><MovementLedger key={`${year}-${period}-${company}`} rows={scoped} onOpenProject={onOpenProject} /></section>
  </section>
}

export function WalletWorkspace({ transactions, wallets, dataThrough, onOpenProject }: { transactions: Transaction[]; wallets: WalletSnapshot[]; dataThrough?: string | null; onOpenProject: (name: string) => void }) {
  const [initialView] = useState(() => storedView<WalletView>(WALLET_VIEW_KEY))
  const [selectedName, setSelectedName] = useState(() => initialView.selectedName && wallets.some((wallet) => wallet.name === initialView.selectedName) ? initialView.selectedName : wallets[0]?.name ?? '')
  const [query, setQuery] = useState(() => typeof initialView.query === 'string' ? initialView.query : '')
  const [scope, setScope] = useState<MovementScope>(() => ['all', 'external', 'internal', 'income', 'expense'].includes(initialView.scope ?? '') ? initialView.scope! : 'all')
  useEffect(() => { storeView(WALLET_VIEW_KEY, { selectedName, query, scope }) }, [query, scope, selectedName])
  const selected = wallets.find((wallet) => wallet.name === selectedName) ?? wallets[0]
  const rows = selected ? transactions.filter((row) => row.wallet === selected.name) : []
  const visible = rows.filter((row) => [row.notes, row.project, row.company, row.source_key].some((value) => String(value ?? '').toLowerCase().includes(query.toLowerCase())))
  const external = rows.filter((row) => !isInternal(row))
  const internal = rows.filter(isInternal)
  const chartRows = recentMonths(external)
  const inflow = external.reduce((sum, row) => sum + cashIn(row), 0)
  const outflow = external.reduce((sum, row) => sum + cashOut(row), 0)
  const gross = wallets.reduce((sum, wallet) => sum + Math.abs(wallet.balance), 0)
  const deficitCount = wallets.filter((wallet) => wallet.balance < 0).length
  const lastMovement = latest(rows)[0]
  const scopedVisible = visible.filter((row) => scope === 'all' || scope === 'external' && !isInternal(row) || scope === 'internal' && isInternal(row) || scope === 'income' && row.transaction_type === 'Pemasukan' || scope === 'expense' && row.transaction_type === 'Pengeluaran')
  const selectedIndex = Math.max(0, wallets.findIndex((wallet) => wallet.name === selected?.name))

  return <section className="financial-ops wallet-workspace">
    <header className="ops-heading"><div><h2>Saldo per dompet</h2><p>Pilih dompet untuk melihat saldo dan transaksinya.</p></div><div className="ops-asof"><span>Data hingga</span><strong>{dataThrough ? day(dataThrough) : '—'}</strong></div></header>
    <div className="wallet-summary-line"><span><WalletCards size={17} />{wallets.length} dompet terhubung</span><strong className={deficitCount ? 'negative' : 'positive'}>{deficitCount} saldo negatif · {wallets.length - deficitCount} saldo positif</strong></div>
    <div className="wallet-rail-context"><span>Dompet {selectedIndex + 1} dari {wallets.length}</span><b><span className="desktop-wallet-hint">Pilih dompet lain</span><span className="mobile-wallet-hint">Geser untuk dompet lain →</span></b></div>
    <nav className="wallet-rail" aria-label="Pilih dompet">{wallets.map((wallet) => <button type="button" key={wallet.source_key} className={wallet.name === selected?.name ? 'active' : ''} onClick={() => { setSelectedName(wallet.name); setScope('all'); setQuery('') }}><span>{wallet.name}</span><small>{walletCompanies(wallet.name)}</small><strong className={wallet.balance >= 0 ? 'positive' : 'negative'}>{amount(wallet.balance)}</strong></button>)}</nav>
    {selected && <>
      <section className="wallet-position"><div><p className="eyebrow">SALDO DOMPET</p><h3>{selected.name}</h3><p className="wallet-company-line">{walletCompanies(selected.name)}</p><strong className={selected.balance >= 0 ? 'positive' : 'negative'}>{amount(selected.balance)}</strong><span>{selected.balance >= 0 ? 'Saldo positif' : 'Saldo negatif'} · {gross ? `${((Math.abs(selected.balance) / gross) * 100).toLocaleString('id-ID', { maximumFractionDigits: 1 })}% dari total saldo semua dompet` : 'tanpa saldo'}</span></div><dl><div><dt>Masuk · semua waktu</dt><dd className="positive">{amount(inflow)}</dd></div><div><dt>Keluar · semua waktu</dt><dd className="negative">{amount(outflow)}</dd></div><div><dt>Selisih · semua waktu</dt><dd className={inflow - outflow >= 0 ? 'positive' : 'negative'}>{amount(inflow - outflow)}</dd></div><div><dt>Transaksi terakhir</dt><dd>{lastMovement ? day(lastMovement.transaction_date) : '—'}</dd></div></dl></section>
      <article className="ops-chart-panel showcase-chart"><header><div><p className="eyebrow">TREN</p><h3>Masuk dan keluar tiap bulan</h3></div><span>6 bulan terakhir · {chartRows.length} transaksi</span></header><div className="ops-chart"><Suspense fallback={<div className="chart-skeleton" />}><FinancialChart kind="monthly" transactions={chartRows} /></Suspense></div></article>
      <section className="ops-ledger-section"><header><div><p className="eyebrow">RIWAYAT DOMPET</p><h3>Mutasi dompet</h3><p className="ops-ledger-scope">{selected.name} · {scopedVisible.length} hasil</p></div><label className="ops-search"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Cari mutasi…" aria-label="Cari mutasi dompet" /></label></header><nav className="movement-filters" aria-label="Filter mutasi">{([['all','Semua'],['external','Eksternal'],['internal','Internal'],['income','Masuk'],['expense','Keluar']] as Array<[MovementScope,string]>).map(([key,label]) => <button type="button" key={key} className={scope === key ? 'active' : ''} onClick={() => setScope(key)}>{label}</button>)}</nav><MovementLedger key={`${selected.name}-${scope}-${query}`} rows={scopedVisible} onOpenProject={onOpenProject} /></section>
    </>}
    <article className="wallet-distribution showcase-chart"><header><div><p className="eyebrow">SEMUA DOMPET</p><h3>Saldo semua dompet</h3></div><span>Total bersih {amount(wallets.reduce((sum, wallet) => sum + wallet.balance, 0))}</span></header><div className="wallet-distribution-chart"><Suspense fallback={<div className="chart-skeleton" />}><FinancialChart kind="wallets" wallets={wallets} /></Suspense></div></article>
  </section>
}
