import { lazy, Suspense, type ReactNode } from 'react'
import { ArrowUpRight, BarChart3, CircleDollarSign, Download, Pencil, Plus, Trash2, WalletCards } from 'lucide-react'

import CashDesk from './CashDesk'
import BusinessSectionReport from './BusinessSectionReport'
import { actionProps } from './actionRegistry'
import { CashflowWorkspace, WalletWorkspace } from './FinancialOperationsWorkspace'
import { useNotification } from './Notifications'
import ProjectReportTimeline from './ProjectReportTimeline'
import { sumMoney, transactionTotal, workspaceTotals, type FinanceDebt, type FinanceProject, type FinanceTransaction, type FinanceWorkspace } from './financeWorkspace'
import { cashTrend, chartProjects, chartTransactions, chartWallets, consolidatedCash, dateLabel, directionLabel, IDR, projectLabel, scopeLabel, walletBalances, workspaceDataThrough } from './financeView'

const FinancialChart = lazy(() => import('./FinancialChart'))

export function OverviewWorkspace({ workspace, onProject, onOpenProjects, onAddProject, onOpenOffice, onOpenReviews, readOnly = false }: { workspace: FinanceWorkspace; onProject: (id: string) => void; onOpenProjects: () => void; onAddProject?: () => void; onOpenOffice: () => void; onOpenReviews?: () => void; readOnly?: boolean }) {
  const totals = workspaceTotals(workspace)
  const consolidated = consolidatedCash(workspace)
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
  const through = workspaceDataThrough(workspace)
  const sections = [
    ['monthly', 'Arus bulanan'], ['position', 'Posisi kas'], ['units', 'Analisis unit'],
    ['timeline', 'Jadwal project'], ...(!readOnly ? [['history', 'Riwayat']] : []),
  ]
  const jump = (id: string) => {
    const target = document.getElementById('overview-' + id)
    target?.focus({ preventScroll: true })
    target?.scrollIntoView?.({ block: 'start' })
  }
  return <div className="finance-page-stack overview-showcase">
    <section className="overview-command">
      <div><h1>Dashboard</h1>{through && <p>Data sampai <time dateTime={through}>{dateLabel(through)}</time></p>}</div>
      <div className="quick-actions">
        {onOpenReviews && <button className="secondary-button" onClick={onOpenReviews} {...actionProps('dashboard.reviews-view')}>Perlu ditinjau</button>}
        {onAddProject && <button className="primary-button" onClick={onAddProject} {...actionProps('dashboard.projects-view')}><Plus size={16} /> Tambah Project</button>}
      </div>
    </section>
    <nav className="desk-index" aria-label="Bagian dashboard">
      {sections.map(([id, label]) => <button key={id} onClick={() => jump(id)}>{label}</button>)}
      <select aria-label="Buka bagian dashboard" value="" onChange={event => jump(event.target.value)}>
        <option value="" disabled>Buka bagian dashboard</option>
        {sections.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
    </nav>
    <div id="overview-monthly" tabIndex={-1}>
      {through ? <CashDesk consolidated={consolidated} workspace={workspace} through={through} onProject={onProject} onOffice={onOpenOffice} />
        : <section aria-label="Tren kas 12 bulan"><h2>Pergerakan kas</h2><p className="workbench-empty">Belum ada transaksi untuk dianalisis.</p></section>}
    </div>
    <div className="overview-workbench" id="overview-position" tabIndex={-1}>
      <section className="workbench-position" aria-label="Posisi keuangan">
        <h2>Kas konsolidasi · seluruh periode</h2>
        <strong className={consolidated < 0 ? 'negative' : undefined}>{IDR.format(consolidated)}</strong>
        <dl>
          <div><dt>Pemasukan</dt><dd className="positive">{IDR.format(totals.income)}</dd></div>
          <div><dt>Pengeluaran</dt><dd className="negative">{IDR.format(totals.expense)}</dd></div>
        </dl>
        <section className="workbench-trend" aria-label="Saldo berjalan">
          <header><div><h2>Saldo berjalan</h2><span>12 bulan terakhir</span></div></header>
          <div className="workbench-chart">
            <Suspense fallback={<div className="chart-skeleton" />}>
              <FinancialChart kind="cash" cashTrend={trend} />
            </Suspense>
          </div>
        </section>
      </section>
      <div className="workbench-breakdown">
        <section className="workbench-wallets" aria-label="Saldo per dompet">
          <header><h2>Dompet</h2><span>{balances.length} sumber dana</span></header>
          <div>
            {!balances.length && <p className="workbench-empty">Belum ada dompet.</p>}
            {balances.map((item) => {
              const expenseShare = item.income ? Math.round((item.expense / item.income) * 100) : null
              return <article key={item.wallet}>
                <div>
                  <span><WalletCards size={16} aria-hidden="true" />{item.wallet}</span>
                  {item.adjusted !== item.balance && <small>Saldo + piutang − hutang: {IDR.format(item.adjusted)}</small>}
                </div>
                <div>
                  <strong>{IDR.format(item.balance)}</strong>
                  <small>{expenseShare === null ? 'Belum ada pemasukan' : `${expenseShare}% pemasukan digunakan`}</small>
                </div>
              </article>
            })}
          </div>
        </section>
        <section className="workbench-operations" aria-label="Ringkasan operasional">
          <h2>Operasional</h2>
          <div><span>Project aktif</span><strong>{active}</strong></div>
          <div><span>Project selesai</span><strong>{completed}</strong></div>
          <div><span>Biaya kantor</span><strong>{IDR.format(totals.office)}</strong></div>
          <div><span>Hutang internal terbuka</span><strong>{IDR.format(openDebt)}</strong></div>
          <footer>
            <button onClick={onOpenProjects} {...actionProps('dashboard.projects-view')}>Lihat Project <ArrowUpRight size={15} aria-hidden="true" /></button>
            <button onClick={onOpenOffice} {...actionProps('dashboard.office-view')}>Operasional kantor <ArrowUpRight size={15} aria-hidden="true" /></button>
          </footer>
        </section>
      </div>
      <section className="workbench-activity" aria-label="Transaksi terbaru">
        <header><h2>Transaksi terbaru</h2></header>
        {recent.length ? <ol>{recent.map((row) => {
          const project = workspace.projects.find((item) => item.id === row.project_id)
          const context = row.scope === 'project' ? projectLabel(project) : 'Operasional kantor'
          const contextRepeated = row.notes?.toLocaleLowerCase('id-ID').includes(context.toLocaleLowerCase('id-ID'))
          return <li key={row.id}>
            <time dateTime={row.date}>{dateLabel(row.date)}</time>
            <div>
              <strong>{row.notes || context}</strong>
              <small>{row.notes && !contextRepeated && <>{context} · </>}{row.wallet}</small>
            </div>
            <span className={row.direction === 'income' ? 'positive' : 'negative'}>
              {row.direction === 'income' ? '+' : '−'}{IDR.format(row.amount)}
            </span>
          </li>
        })}</ol> : <p className="workbench-empty">Belum ada transaksi tercatat.</p>}
      </section>
    </div>
    <div id="overview-units" tabIndex={-1}><BusinessSectionReport transactions={transactions} wallets={wallets} /></div>
    <section className="overview-chart-grid" aria-label="Analitik utama">
      <article className="showcase-chart"><header><div><p className="eyebrow">LIKUIDITAS</p><h2>Sebaran saldo dompet</h2></div><span>{wallets.length} sumber dana</span></header><div><Suspense fallback={<div className="chart-skeleton" />}><FinancialChart kind="wallets" wallets={wallets} /></Suspense></div></article>
      <article className="showcase-chart"><header><div><p className="eyebrow">PROJECT</p><h2>Kontribusi Project terbesar</h2></div><span>Arus bersih Project</span></header><div><Suspense fallback={<div className="chart-skeleton" />}><FinancialChart kind="projects" projects={projects} /></Suspense></div></article>
    </section>
    <div id="overview-timeline" tabIndex={-1}><ProjectReportTimeline transactions={transactions} projects={projects} asOf={through} dataThrough={through} onAddProject={onAddProject} /></div>
    {!readOnly && <section id="overview-history" tabIndex={-1} className="audit-command"><header><div><p className="eyebrow">RIWAYAT PERUBAHAN</p><h2>Riwayat perubahan</h2></div><small>{workspace.audit.length} perubahan tercatat</small></header>{audit.length ? <ol>{audit.map((event) => <li key={event.id}><span className={`audit-action ${event.action}`}>{event.action === 'create' ? 'Tambah' : event.action === 'update' ? 'Ubah' : event.action === 'delete' ? 'Hapus' : 'Atur ulang'}</span><div><strong>{event.summary}</strong><small>{new Date(event.at).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })}</small></div></li>)}</ol> : <div className="audit-empty">Belum ada perubahan manual.</div>}</section>}
  </div>
}

export function CashflowWorkspacePage({ workspace, onOpenProject }: { workspace: FinanceWorkspace; onOpenProject: (name: string) => void }) {
  const openDebt = sumMoney(workspace.debts.map((debt) => debt.amount - debt.repaid), 'saldo hutang')
  return <CashflowWorkspace transactions={chartTransactions(workspace, true)} cashTrend={cashTrend(workspace)} wallets={chartWallets(workspace)} internalOpen={openDebt} dataThrough={workspaceDataThrough(workspace)} onOpenProject={onOpenProject} />
}

export function WalletWorkspacePage({ workspace, onOpenProject }: { workspace: FinanceWorkspace; onOpenProject: (name: string) => void }) {
  return <WalletWorkspace transactions={chartTransactions(workspace, true)} wallets={chartWallets(workspace)} dataThrough={workspaceDataThrough(workspace)} onOpenProject={onOpenProject} />
}

const CATEGORY_NAMES = [
  'dp', 'dp 1', 'dp 2', 'pelunasan', 'operasional project', 'bahan alat', 'gaji', 'lain-lain',
  'listrikair', 'konsumsi', 'peralatan', 'lain lain', 'listrik & utilitas', 'sewa & fasilitas',
  'gaji & honor', 'peralatan kantor', 'transportasi', 'administrasi', 'lainnya', 'bahan', 'bonus', 'akomodasi', 'alat',
]

function categoryTone(category: string) {
  const key = category.trim().toLocaleLowerCase('id-ID')
  const known = CATEGORY_NAMES.indexOf(key)
  if (known >= 0) return known
  return [...key].reduce((value, letter) => (value * 31 + letter.charCodeAt(0)) >>> 0, 0) % CATEGORY_NAMES.length
}

export function TransactionRows({
  rows, projects, compact, showWallet = true, projectContext = false, onEdit, onDelete, onCorrect, onReverse, lifecycleBusyId, renderEvidence,
}: {
  rows: FinanceTransaction[]
  projects: FinanceProject[]
  compact?: boolean
  showWallet?: boolean
  projectContext?: boolean
  onEdit?: (row: FinanceTransaction) => void
  onDelete?: (row: FinanceTransaction) => void
  onCorrect?: (row: FinanceTransaction) => void
  onReverse?: (row: FinanceTransaction) => void
  lifecycleBusyId?: string | null
  renderEvidence?: (row: FinanceTransaction) => ReactNode
}) {
  const map = new Map(projects.map((project) => [project.id, project]))
  const actions = !compact && Boolean(onEdit || onDelete || onCorrect || onReverse)
  return <div className="transaction-table-container">
    {projectContext && <p className="transaction-scroll-hint">Geser tabel untuk melihat seluruh kolom <span aria-hidden="true">→</span></p>}
    <div className={`workspace-table-wrap transaction-records${projectContext ? ' is-project-context' : ''}${renderEvidence ? ' has-evidence' : ''}`} role="region" aria-label="Tabel transaksi" tabIndex={0}>
    <table className="workspace-table">
      <colgroup><col className="transaction-col-date" /><col className="transaction-col-description" />{!projectContext && <col className="transaction-col-activity" />}<col className="transaction-col-category" />{showWallet && <col className="transaction-col-wallet" />}<col className="transaction-col-direction" /><col className="transaction-col-amount" />{renderEvidence && <col className="transaction-col-evidence" />}{actions && <col className="transaction-col-actions" />}</colgroup>
      <thead><tr><th scope="col">Tanggal</th><th scope="col">Keterangan</th>{!projectContext && <th scope="col">Aktivitas</th>}<th scope="col">Kategori</th>{showWallet && <th scope="col">Dompet</th>}<th scope="col" className="number income-column">Pemasukan</th><th scope="col" className="number expense-column">Pengeluaran</th>{renderEvidence && <th scope="col">Bukti</th>}{actions && <th scope="col" className="transaction-action-heading">Aksi</th>}</tr></thead>
      <tbody>{rows.map((row) => {
        const category = row.category?.trim() || row.office_category?.trim() || ''
        const income = row.direction === 'income'
        return <tr key={row.id}>
          <td data-label="Tanggal">{dateLabel(row.date)}</td>
          <td data-label="Keterangan"><strong>{row.notes || '—'}</strong><small>{projectContext && row.purchased_by ? `Dibeli oleh ${row.purchased_by}` : row.company ?? (row.scope === 'office' ? 'Operasional Kantor' : '—')}</small></td>
          {!projectContext && <td data-label="Aktivitas">{row.scope === 'project' ? projectLabel(map.get(row.project_id ?? '')) : 'Operasional Kantor'}</td>}
          <td data-label="Kategori">{category ? <span className="transaction-category-tag" data-tone={categoryTone(category)}><span aria-hidden="true" className="transaction-category-tag-dot" /><span>{category}</span></span> : <span className="transaction-category-tag-empty">Tidak tercatat</span>}</td>
          {showWallet && <td data-label="Dompet"><span className="wallet-chip">{row.wallet}</span></td>}
          <td data-label="Pemasukan" className={`number income-column ${income ? 'positive' : ''}`}>{income ? <span>{IDR.format(row.amount)}</span> : <span className="transaction-amount-empty">—</span>}</td>
          <td data-label="Pengeluaran" className={`number expense-column ${income ? '' : 'negative'}`}>{income ? <span className="transaction-amount-empty">—</span> : <><span>{IDR.format(row.amount)}</span>{(row.admin_fee ?? 0) > 0 && <small>Biaya Admin {IDR.format(row.admin_fee ?? 0)}</small>}</>}</td>
          {renderEvidence && <td data-label="Bukti">{renderEvidence(row)}</td>}
          {actions && <td data-label="Aksi"><div className="row-actions">{onEdit && <button aria-label={`Ubah transaksi ${row.notes}`} onClick={() => onEdit(row)}><Pencil size={15} /></button>}{onDelete && <button className="danger" aria-label={`Hapus transaksi ${row.notes}`} onClick={() => onDelete(row)}><Trash2 size={15} /></button>}{onCorrect && row.canonical_transaction_id && row.transaction_version && <button disabled={lifecycleBusyId === row.id} aria-label={`Koreksi transaksi ${row.notes}`} onClick={() => onCorrect(row)} {...actionProps(row.scope === 'project' ? 'projects.transaction-correct' : 'office.transaction-correct')}><Pencil size={15} /></button>}{onReverse && row.canonical_transaction_id && row.transaction_version && <button disabled={lifecycleBusyId === row.id} className="danger" aria-label={`Hapus transaksi ${row.notes}`} onClick={() => onReverse(row)} {...actionProps(row.scope === 'project' ? 'projects.transaction-reverse' : 'office.transaction-reverse')}><Trash2 size={15} /></button>}</div></td>}
        </tr>
      })}</tbody>
    </table>
    </div>
  </div>
}


export function OfficeWorkspace({ workspace, onAdd, onEdit, onDelete, onCorrect, onReverse, lifecycleBusyId, readOnly = false, canCreateTransactions = false }: { workspace: FinanceWorkspace; onAdd: () => void; onEdit: (row: FinanceTransaction) => void; onDelete: (row: FinanceTransaction) => void; onCorrect?: (row: FinanceTransaction) => void; onReverse?: (row: FinanceTransaction) => void; lifecycleBusyId?: string | null; readOnly?: boolean; canCreateTransactions?: boolean }) {
  const rows = workspace.transactions.filter((row) => row.scope === 'office').sort((a, b) => b.date.localeCompare(a.date))
  const total = sumMoney(rows.map(transactionTotal), 'biaya kantor')
  const byWallet = walletBalances({ ...workspace, transactions: rows })
  return <section className="finance-page-stack"><section className="office-summary"><article><CircleDollarSign /><span><small>Total biaya kantor</small><strong>{IDR.format(total)}</strong></span></article>{byWallet.map((item) => <article key={item.wallet}><WalletCards /><span><small>{item.wallet}</small><strong>{IDR.format(item.expense)}</strong></span></article>)}</section>{rows.length ? <TransactionRows rows={rows} projects={workspace.projects} onEdit={readOnly ? undefined : onEdit} onDelete={readOnly ? undefined : onDelete} onCorrect={onCorrect} onReverse={onReverse} lifecycleBusyId={lifecycleBusyId} /> : <div className="ops-empty"><strong>Belum ada biaya kantor tercatat.</strong>{(!readOnly || canCreateTransactions) && <button className="primary-button" onClick={onAdd}><Plus size={16} /> Catat biaya</button>}</div>}</section>
}

export function DebtWorkspace({ workspace, onAdd, onEdit, onDelete, onRepay, onCorrect, onReverse, canCreate = true }: { workspace: FinanceWorkspace; onAdd: () => void; onEdit?: (row: FinanceDebt) => void; onDelete?: (row: FinanceDebt) => void; onRepay?: (row: FinanceDebt) => void; onCorrect?: (row: FinanceDebt) => void; onReverse?: (row: FinanceDebt) => void; canCreate?: boolean }) {
  const open = sumMoney(workspace.debts.map((debt) => debt.amount - debt.repaid), 'saldo hutang')
  const actions = Boolean(onRepay || onCorrect || onReverse || onEdit || onDelete)
  return <section className="finance-page-stack">{workspace.debts.length > 0 && canCreate && <header className="command-head"><button className="primary-button" onClick={onAdd}><Plus size={16} /> Tambah hutang</button></header>}<section className="debt-total"><BarChart3 /><span><small>Saldo hutang terbuka</small><strong>{IDR.format(open)}</strong></span></section>{workspace.debts.length ? <div className="workspace-table-wrap debt-records"><table className="workspace-table"><thead><tr><th>Tanggal</th><th>Peminjam</th><th>Pemberi dana</th><th>Project</th><th>Jatuh tempo</th><th>Keterangan</th><th>Terbayar</th><th>Terbuka</th>{actions && <th>Aksi</th>}</tr></thead><tbody>{workspace.debts.map((debt) => { const outstanding = debt.amount - debt.repaid; const project = workspace.projects.find((item) => item.id === debt.project_id); return <tr key={debt.id}><td data-label="Tanggal">{dateLabel(debt.date)}</td><td data-label="Peminjam">{debt.borrower}</td><td data-label="Pemberi dana">{debt.lender}</td><td data-label="Project">{project?.name ?? '—'}</td><td data-label="Jatuh tempo">{debt.due_at ? dateLabel(debt.due_at) : '—'}</td><td data-label="Keterangan">{debt.notes}</td><td data-label="Terbayar">{IDR.format(debt.repaid)}</td><td data-label="Terbuka"><strong>{IDR.format(outstanding)}</strong></td>{actions && <td data-label="Aksi"><div className="row-actions">{onRepay && outstanding > 0 && <button aria-label={`Bayar hutang ${debt.notes}`} onClick={() => onRepay(debt)}>Bayar</button>}{onCorrect && <button aria-label={`Koreksi hutang ${debt.notes}`} onClick={() => onCorrect(debt)}>Koreksi</button>}{onReverse && <button className="danger" aria-label={`Balik kejadian hutang ${debt.notes}`} onClick={() => onReverse(debt)}>Reversal</button>}{onEdit && <button aria-label={`Ubah hutang ${debt.notes}`} onClick={() => onEdit(debt)}><Pencil size={15} /></button>}{onDelete && <button className="danger" aria-label={`Hapus hutang ${debt.notes}`} onClick={() => onDelete(debt)}><Trash2 size={15} /></button>}</div></td>}</tr>})}</tbody></table></div> : <div className="ops-empty"><strong>Belum ada hutang tercatat.</strong>{canCreate && <button className="primary-button" onClick={onAdd}><Plus size={16} /> Tambah hutang</button>}</div>}</section>
}

export function downloadCsv(workspace: FinanceWorkspace) {
  const header = ['Tanggal', 'Jenis', 'Aktivitas', 'Dompet', 'Perusahaan', 'Project', 'Kategori', 'Jumlah', 'Biaya Admin', 'Keterangan']
  const projectMap = new Map(workspace.projects.map((project) => [project.id, project.name]))
  const cell = (value: unknown) => { let text = String(value ?? ''); if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`; return /[;"\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text }
  const body = workspace.transactions.map((row) => [row.date, directionLabel(row.direction), scopeLabel(row.scope), row.wallet, row.company, projectMap.get(row.project_id ?? ''), row.office_category, row.amount, row.admin_fee ?? 0, row.notes].map(cell).join(';'))
  const blob = new Blob([`\uFEFF${[header.join(';'), ...body].join('\r\n')}\r\n`], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob); const anchor = document.createElement('a'); anchor.href = url; anchor.download = `hollawall-keuangan-${new Date().toISOString().slice(0, 10)}.csv`; anchor.click(); URL.revokeObjectURL(url)
}

export function ExportButton({ workspace }: { workspace: FinanceWorkspace }) {
  const notify = useNotification()
  const exportCsv = () => {
    try { downloadCsv(workspace); notify('CSV diunduh.', 'success') }
    catch { notify('CSV belum dapat dibuat. Coba lagi.', 'error') }
  }
  return <button className="secondary-button export-button" aria-label="Ekspor CSV" onClick={exportCsv} {...actionProps('reports.export-csv')}><Download size={16} /><span>Ekspor CSV</span></button>
}
