import { lazy, Suspense } from 'react'
import { BarChart3, CircleDollarSign, Database, Download, Pencil, Plus, RotateCcw, Trash2, WalletCards } from 'lucide-react'

import BusinessSectionReport from './BusinessSectionReport'
import { actionProps } from './actionRegistry'
import { CashflowWorkspace, WalletWorkspace } from './FinancialOperationsWorkspace'
import ProjectReportTimeline from './ProjectReportTimeline'
import { sumMoney, transactionTotal, workspaceTotals, type FinanceDebt, type FinanceProject, type FinanceTransaction, type FinanceWorkspace } from './financeWorkspace'
import { cashTrend, chartProjects, chartTransactions, chartWallets, dateLabel, directionLabel, IDR, projectLabel, scopeLabel, walletBalances, workspaceDataThrough } from './financeView'

const FinancialChart = lazy(() => import('./FinancialChart'))

export function DemoBanner({ updatedAt, onReset }: { updatedAt: string; onReset: () => void }) {
  return <section className="demo-workspace-banner" aria-label="Status data demo"><Database size={18} aria-hidden="true" /><div><strong>Mode demo<span className="demo-banner-context"> · data browser</span></strong><span className="demo-banner-summary">Keuangan demo lokal, bukan buku besar produksi.</span><details className="demo-banner-details"><summary>Informasi sumber data</summary><span>Data keuangan demo tersimpan di browser ini dan tidak terhubung ke buku besar produksi. Data Presensi privat dibaca dari server.</span></details></div><small>Diperbarui {new Date(updatedAt).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })}</small><button type="button" onClick={onReset}><RotateCcw size={15} /> Reset data demo</button></section>
}

export function OverviewWorkspace({ workspace, onOpenProjects, onAddProject, onOpenOffice, onOpenReviews, readOnly = false }: { workspace: FinanceWorkspace; onOpenProjects: () => void; onAddProject?: () => void; onOpenOffice: () => void; onOpenReviews?: () => void; readOnly?: boolean }) {
  const totals = workspaceTotals(workspace)
  const balances = walletBalances(workspace)
  const transactions = chartTransactions(workspace)
  const wallets = chartWallets(workspace)
  const projects = chartProjects(workspace)
  const trend = cashTrend(workspace)
  const active = workspace.projects.filter((project) => project.status === 'active').length
  const completed = workspace.projects.filter((project) => project.status === 'completed').length
  const openDebt = sumMoney(workspace.debts.map((debt) => debt.amount - debt.repaid), 'saldo hutang')
  const recent = [...workspace.transactions].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 6)
  const audit = [...workspace.audit].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 6)
  return <div className="finance-page-stack overview-showcase">
    <section className="overview-command"><div><h1>Dashboard</h1><p>Posisi kas, transaksi terbaru, dan aktivitas Project.</p></div><div className="quick-actions"><button className="primary-button" onClick={onOpenProjects} {...actionProps('dashboard.projects-view')}>Lihat Project</button>{onAddProject && <button className="secondary-button" onClick={onAddProject} {...actionProps('dashboard.projects-view')}><Plus size={16} /> Tambah Project</button>}<button className="secondary-button" onClick={onOpenOffice} {...actionProps('dashboard.office-view')}>Operasional kantor</button>{onOpenReviews && <button className="secondary-button" onClick={onOpenReviews} {...actionProps('dashboard.reviews-view')}>Perlu ditinjau</button>}</div></section>
    <section className="overview-position" aria-label="Posisi kas">
      <div className="overview-position-total"><span>Kas konsolidasi</span><strong className={totals.net >= 0 ? 'positive' : 'negative'}>{IDR.format(totals.net)}</strong><p><span className="positive">{IDR.format(totals.income)} masuk</span><span aria-hidden="true">·</span><span className="negative">{IDR.format(totals.expense)} keluar</span></p></div>
      <div className="overview-wallet-list" aria-label="Saldo per dompet">{balances.map((item) => <article key={item.wallet}><span><WalletCards size={16} aria-hidden="true" />{item.wallet}</span><strong>{IDR.format(item.balance)}</strong><small>Disesuaikan {IDR.format(item.adjusted)}</small></article>)}</div>
    </section>
    <section className="finance-kpis" aria-label="Ringkasan operasional"><article><small>Project aktif</small><strong>{active}</strong><span>{completed} Project selesai</span></article><article><small>Biaya kantor</small><strong>{IDR.format(totals.office)}</strong><span>Terpisah dari seluruh Project</span></article><article><small>Hutang internal terbuka</small><strong>{IDR.format(openDebt)}</strong><span>Tidak mengubah kas konsolidasi</span></article></section>
    {!readOnly && <section className="recent-command"><header><h2>Transaksi terbaru</h2><span>6 terakhir</span></header><TransactionRows rows={recent} projects={workspace.projects} compact /></section>}
    <BusinessSectionReport transactions={transactions} wallets={wallets} />
    <section className="overview-chart-grid" aria-label="Analitik utama">
      <article className="showcase-chart"><header><div><h2>Tren kas</h2><span>12 bulan terakhir</span></div></header><div><Suspense fallback={<div className="chart-skeleton" />}><FinancialChart kind="cash" cashTrend={trend} /></Suspense></div></article>
      <article className="showcase-chart"><header><div><h2>Saldo dompet</h2><span>{wallets.length} sumber dana</span></div></header><div><Suspense fallback={<div className="chart-skeleton" />}><FinancialChart kind="wallets" wallets={wallets} /></Suspense></div></article>
      <article className="showcase-chart"><header><div><h2>Project dengan arus bersih tertinggi</h2><span>Kontribusi Project</span></div></header><div><Suspense fallback={<div className="chart-skeleton" />}><FinancialChart kind="projects" projects={projects} /></Suspense></div></article>
    </section>
    <ProjectReportTimeline transactions={transactions} projects={projects} asOf={workspaceDataThrough(workspace)} dataThrough={workspaceDataThrough(workspace)} onAddProject={onAddProject} showSourceDetails={!readOnly} />
    {!readOnly && <section className="audit-command"><header><div><h2>Riwayat perubahan</h2></div><small>{workspace.audit.length} perubahan tercatat</small></header>{audit.length ? <ol>{audit.map((event) => <li key={event.id}><span className={`audit-action ${event.action}`}>{event.action === 'create' ? 'Tambah' : event.action === 'update' ? 'Ubah' : event.action === 'delete' ? 'Hapus' : 'Reset'}</span><div><strong>{event.summary}</strong><small>{new Date(event.at).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })}</small></div></li>)}</ol> : <div className="audit-empty">Belum ada perubahan manual pada data demo.</div>}</section>}
  </div>
}

export function CashflowWorkspacePage({ workspace, onOpenProject }: { workspace: FinanceWorkspace; onOpenProject: (name: string) => void }) {
  const openDebt = sumMoney(workspace.debts.map((debt) => debt.amount - debt.repaid), 'saldo hutang')
  return <CashflowWorkspace transactions={chartTransactions(workspace, true)} cashTrend={cashTrend(workspace)} wallets={chartWallets(workspace)} internalOpen={openDebt} dataThrough={workspaceDataThrough(workspace)} onOpenProject={onOpenProject} showSourceDetails={workspace.mode === 'demo'} />
}

export function WalletWorkspacePage({ workspace, onOpenProject }: { workspace: FinanceWorkspace; onOpenProject: (name: string) => void }) {
  return <WalletWorkspace transactions={chartTransactions(workspace, true)} wallets={chartWallets(workspace)} dataThrough={workspaceDataThrough(workspace)} onOpenProject={onOpenProject} showSourceDetails={workspace.mode === 'demo'} />
}

export function TransactionRows({
  rows,
  projects,
  compact,
  showWallet = true,
  onEdit,
  onDelete,
  onCorrect,
  onReverse,
  lifecycleBusyId,
}: {
  rows: FinanceTransaction[]
  projects: FinanceProject[]
  compact?: boolean
  showWallet?: boolean
  onEdit?: (row: FinanceTransaction) => void
  onDelete?: (row: FinanceTransaction) => void
  onCorrect?: (row: FinanceTransaction) => void
  onReverse?: (row: FinanceTransaction) => void
  lifecycleBusyId?: string | null
}) {
  const map = new Map(projects.map((project) => [project.id, project]))
  const actions = Boolean(onEdit || onDelete || onCorrect || onReverse)
  return <div className="workspace-table-wrap"><table className="workspace-table transaction-table"><thead><tr><th>Tanggal</th><th>Keterangan</th><th>Aktivitas</th>{showWallet && <th className="wallet-column">Dompet</th>}<th className="number income-column">Pemasukan</th><th className="number expense-column">Pengeluaran</th>{!compact && actions && <th>Aksi</th>}</tr></thead><tbody>{rows.map((row) => { const income = row.direction === 'income'; return <tr key={row.id}><td data-label="Tanggal">{dateLabel(row.date)}</td><td data-label="Keterangan"><strong>{row.notes}</strong><small>{row.office_category ?? row.company ?? '—'}</small>{compact && <small className="compact-mobile-context">{row.scope === 'project' ? projectLabel(map.get(row.project_id ?? '')) : 'Operasional Kantor'}</small>}</td><td data-label="Aktivitas">{row.scope === 'project' ? projectLabel(map.get(row.project_id ?? '')) : 'Operasional Kantor'}</td>{showWallet && <td className="wallet-column" data-label="Dompet"><span className="wallet-chip">{row.wallet}</span></td>}<td data-label="Pemasukan" className={`number income-column ${income ? 'positive' : ''}`}>{income ? <span>{IDR.format(row.amount)}</span> : <span className="transaction-amount-empty">—</span>}</td><td data-label="Pengeluaran" className={`number expense-column ${income ? '' : 'negative'}`}>{income ? <span className="transaction-amount-empty">—</span> : <><span>{IDR.format(row.amount)}</span>{(row.admin_fee ?? 0) > 0 && <small>Biaya Admin {IDR.format(row.admin_fee ?? 0)}</small>}</>}</td>{!compact && actions && <td data-label="Aksi"><div className="row-actions">{onEdit && <button aria-label={`Ubah transaksi ${row.notes}`} onClick={() => onEdit(row)}><Pencil size={15} /></button>}{onDelete && <button className="danger" aria-label={`Hapus transaksi ${row.notes}`} onClick={() => onDelete(row)}><Trash2 size={15} /></button>}{onCorrect && row.canonical_transaction_id && row.transaction_version && <button disabled={lifecycleBusyId === row.id} aria-label={`Koreksi transaksi ${row.notes}`} onClick={() => onCorrect(row)} {...actionProps(row.scope === 'project' ? 'projects.transaction-correct' : 'office.transaction-correct')}><Pencil size={15} /></button>}{onReverse && row.canonical_transaction_id && row.transaction_version && <button disabled={lifecycleBusyId === row.id} className="danger" aria-label={`Hapus transaksi ${row.notes}`} onClick={() => onReverse(row)} {...actionProps(row.scope === 'project' ? 'projects.transaction-reverse' : 'office.transaction-reverse')}><Trash2 size={15} /></button>}</div></td>}</tr>})}</tbody></table></div>
}


export function OfficeWorkspace({ workspace, onAdd, onEdit, onDelete, onCorrect, onReverse, lifecycleBusyId, readOnly = false, canCreateTransactions = false }: { workspace: FinanceWorkspace; onAdd: () => void; onEdit: (row: FinanceTransaction) => void; onDelete: (row: FinanceTransaction) => void; onCorrect?: (row: FinanceTransaction) => void; onReverse?: (row: FinanceTransaction) => void; lifecycleBusyId?: string | null; readOnly?: boolean; canCreateTransactions?: boolean }) {
  const rows = workspace.transactions.filter((row) => row.scope === 'office').sort((a, b) => b.date.localeCompare(a.date))
  const total = sumMoney(rows.map(transactionTotal), 'biaya kantor')
  const byWallet = walletBalances({ ...workspace, transactions: rows })
  return <section className="finance-page-stack"><header className="command-head">{(!readOnly || canCreateTransactions) && <button className="primary-button" onClick={onAdd}><Plus size={16} /> Catat biaya</button>}</header><section className="office-summary"><article><CircleDollarSign /><span><small>Total biaya kantor</small><strong>{IDR.format(total)}</strong></span></article>{byWallet.map((item) => <article key={item.wallet}><WalletCards /><span><small>{item.wallet}</small><strong>{IDR.format(item.expense)}</strong></span></article>)}</section><TransactionRows rows={rows} projects={workspace.projects} onEdit={readOnly ? undefined : onEdit} onDelete={readOnly ? undefined : onDelete} onCorrect={onCorrect} onReverse={onReverse} lifecycleBusyId={lifecycleBusyId} /></section>
}

export function DebtWorkspace({ workspace, onAdd, onEdit, onDelete, onRepay, onCorrect, onReverse, canCreate = true }: { workspace: FinanceWorkspace; onAdd: () => void; onEdit?: (row: FinanceDebt) => void; onDelete?: (row: FinanceDebt) => void; onRepay?: (row: FinanceDebt) => void; onCorrect?: (row: FinanceDebt) => void; onReverse?: (row: FinanceDebt) => void; canCreate?: boolean }) {
  const open = sumMoney(workspace.debts.map((debt) => debt.amount - debt.repaid), 'saldo hutang')
  const actions = Boolean(onRepay || onCorrect || onReverse || onEdit || onDelete)
  return <section className="finance-page-stack"><header className="command-head">{canCreate && <button className="primary-button" onClick={onAdd}><Plus size={16} /> Tambah hutang</button>}</header><section className="debt-total"><BarChart3 /><span><small>Saldo hutang terbuka</small><strong>{IDR.format(open)}</strong></span></section><div className="workspace-table-wrap"><table className="workspace-table"><thead><tr><th>Tanggal</th><th>Peminjam</th><th>Pemberi dana</th><th>Project</th><th>Jatuh tempo</th><th>Keterangan</th><th>Terbayar</th><th>Terbuka</th>{actions && <th>Aksi</th>}</tr></thead><tbody>{workspace.debts.map((debt) => { const outstanding = debt.amount - debt.repaid; const project = workspace.projects.find((item) => item.id === debt.project_id); return <tr key={debt.id}><td data-label="Tanggal">{dateLabel(debt.date)}</td><td data-label="Peminjam">{debt.borrower}</td><td data-label="Pemberi dana">{debt.lender}</td><td data-label="Project">{project?.name ?? '—'}</td><td data-label="Jatuh tempo">{debt.due_at ? dateLabel(debt.due_at) : '—'}</td><td data-label="Keterangan">{debt.notes}</td><td data-label="Terbayar">{IDR.format(debt.repaid)}</td><td data-label="Terbuka"><strong>{IDR.format(outstanding)}</strong></td>{actions && <td data-label="Aksi"><div className="row-actions">{onRepay && outstanding > 0 && <button aria-label={`Bayar hutang ${debt.notes}`} onClick={() => onRepay(debt)}>Bayar</button>}{onCorrect && <button aria-label={`Koreksi hutang ${debt.notes}`} onClick={() => onCorrect(debt)}>Koreksi</button>}{onReverse && <button className="danger" aria-label={`Balik kejadian hutang ${debt.notes}`} onClick={() => onReverse(debt)}>Reversal</button>}{onEdit && <button aria-label={`Ubah hutang ${debt.notes}`} onClick={() => onEdit(debt)}><Pencil size={15} /></button>}{onDelete && <button className="danger" aria-label={`Hapus hutang ${debt.notes}`} onClick={() => onDelete(debt)}><Trash2 size={15} /></button>}</div></td>}</tr>})}</tbody></table></div></section>
}

export function downloadCsv(workspace: FinanceWorkspace) {
  const header = ['Tanggal', 'Jenis', 'Aktivitas', 'Dompet', 'Perusahaan', 'Project', 'Kategori', 'Jumlah', 'Biaya Admin', 'Keterangan']
  const projectMap = new Map(workspace.projects.map((project) => [project.id, project.name]))
  const cell = (value: unknown) => { let text = String(value ?? ''); if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`; return /[;"\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text }
  const body = workspace.transactions.map((row) => [row.date, directionLabel(row.direction), scopeLabel(row.scope), row.wallet, row.company, projectMap.get(row.project_id ?? ''), row.office_category, row.amount, row.admin_fee ?? 0, row.notes].map(cell).join(';'))
  const blob = new Blob([`\uFEFF${[header.join(';'), ...body].join('\r\n')}\r\n`], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob); const anchor = document.createElement('a'); anchor.href = url; anchor.download = `hollawall-${workspace.mode}-${new Date().toISOString().slice(0, 10)}.csv`; anchor.click(); URL.revokeObjectURL(url)
}

export function ExportButton({ workspace }: { workspace: FinanceWorkspace }) {
  return <button className="secondary-button export-button" aria-label="Ekspor CSV" onClick={() => downloadCsv(workspace)} {...actionProps('reports.export-csv')}><Download size={16} /><span>Ekspor CSV</span></button>
}
