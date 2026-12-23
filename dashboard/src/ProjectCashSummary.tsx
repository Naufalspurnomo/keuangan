import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { ChevronDown, Download } from 'lucide-react'
import { projectProfitAndLoss, transactionTotal, type FinanceProject, type FinanceTransaction } from './financeWorkspace'
import { dateLabel, IDR } from './financeView'
import { paymentSummaryErrorMessage, type ProjectDocumentApi, type ProjectDocumentSession } from './projectDocumentApi'
import type { ProjectPaymentSummary } from './projectDocuments'
import ProjectIdealSimulation from './ProjectIdealSimulation'
import { exportProjectCashPdf } from './projectCashPdf'

const COLORS = ['#168b82', '#dc8d36', '#5f7fb2', '#b55e73', '#8a75a9', '#87a153', '#598c9d', '#c77a57']
const REMAINING_COLOR = '#168464'
const CATEGORY_COLORS: Record<string, string> = { bahan: '#a16a3b', 'bahan alat': '#b05a8b', gaji: '#be6058', konsumsi: '#879344', bonus: '#8b6bb4', akomodasi: '#4d879b', alat: '#748a49' }

function categoryColor(name: string) {
  const key = name.trim().toLocaleLowerCase('id-ID')
  const hash = [...key].reduce((value, letter) => (value * 31 + letter.charCodeAt(0)) >>> 0, 0)
  return CATEGORY_COLORS[key] ?? COLORS[hash % COLORS.length]
}

function labelColor(hex: string) {
  const channels = [1, 3, 5].map((index) => {
    const value = parseInt(hex.slice(index, index + 2), 16) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  const luminance = 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
  return luminance > 0.179 ? '#000000' : '#ffffff'
}

function formatShare(share: number) {
  if (share > 0 && share < 0.1) return '<0,1%'
  return `${share.toLocaleString('id-ID', { maximumFractionDigits: 1 })}%`
}

function grouped(rows: FinanceTransaction[], direction: 'income' | 'expense') {
  const groups = new Map<string, { name: string; amount: number; rows: { transaction: FinanceTransaction; amount: number; feeOnly: boolean }[] }>()
  for (const row of rows) {
    const feeOnly = direction === 'expense' && row.direction === 'income' && (row.admin_fee ?? 0) > 0
    if (row.direction !== direction && !feeOnly) continue
    const label = feeOnly ? 'Biaya admin pemasukan' : row.category?.trim() || 'Tidak tercatat'
    const group = groups.get(label) ?? { name: label, amount: 0, rows: [] }
    const amount = feeOnly ? row.admin_fee ?? 0 : direction === 'income' ? row.amount : transactionTotal(row)
    group.amount += amount
    group.rows.push({ transaction: row, amount, feeOnly })
    groups.set(label, group)
  }
  return [...groups.values()].sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name, 'id'))
}

export default function ProjectCashSummary({ project, rows, api, onOpenContract, onReviewDocuments, simulationStorage = 'demo', session, onRefresh }: { project: FinanceProject; rows: FinanceTransaction[]; api: ProjectDocumentApi; onOpenContract?: () => void; onReviewDocuments?: () => void; simulationStorage?: 'demo' | 'temporary' | 'shared'; session?: ProjectDocumentSession; onRefresh?: () => Promise<void> }) {
  const [paymentSummary, setPaymentSummary] = useState<ProjectPaymentSummary | null>(null)
  const [paymentError, setPaymentError] = useState('')
  const [expandedCategories, setExpandedCategories] = useState<Set<string>>(() => new Set())
  const [exporting, setExporting] = useState(false)
  const [exportStatus, setExportStatus] = useState('')
  const requestId = useRef(0)
  const loadPayment = useCallback(async () => {
    const request = ++requestId.current
    setPaymentError('')
    setPaymentSummary(null)
    try { const result = await api.getPaymentSummary(project.id); if (request === requestId.current) setPaymentSummary(result) }
    catch (error) { if (request === requestId.current) { setPaymentSummary(null); setPaymentError(paymentSummaryErrorMessage(error, 'Rincian kontrak belum dapat dimuat.')) } }
  }, [api, project.id])
  useEffect(() => { void loadPayment(); return () => { requestId.current += 1 } }, [loadPayment, rows])
  const projectRows = rows.filter((row) => row.project_id === project.id)
  const totals = projectProfitAndLoss(project, projectRows, true)
  const paymentMismatch = simulationStorage === 'shared' && paymentSummary !== null && paymentSummary.paid_total !== totals.income
  const income = grouped(projectRows, 'income')
  const expenses = grouped(projectRows, 'expense')
  const exportCashPdf = async () => {
    if (exporting || !projectRows.length) return
    setExporting(true)
    setExportStatus('')
    try {
      await exportProjectCashPdf(project, projectRows)
      setExportStatus('PDF Rincian Kas disiapkan.')
    } catch {
      setExportStatus('PDF belum dapat dibuat. Coba lagi.')
    } finally {
      setExporting(false)
    }
  }
  const toggleCategory = (key: string) => setExpandedCategories((current) => {
    const next = new Set(current)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  })
  const statementGroups = [
    { id: 'income', title: 'Pemasukan Project', empty: 'Belum ada pemasukan.', total: totals.income, label: 'Total pemasukan', groups: income },
    { id: 'expense', title: 'Pengeluaran Project', empty: 'Belum ada pengeluaran.', total: totals.expense, label: 'Total pengeluaran', groups: expenses },
  ]
  const incomeTotal = totals.income
  const expenseTotal = totals.expense
  const remaining = Math.max(incomeTotal - expenseTotal, 0)
  const deficit = Math.max(expenseTotal - incomeTotal, 0)
  const deficitMode = deficit > 0
  const compositionEmpty = incomeTotal <= 0 && expenseTotal <= 0
  const compositionScale = deficitMode ? (expenseTotal > 0 ? 100 / expenseTotal : 0) : (incomeTotal > 0 ? 100 / incomeTotal : 0)
  const remainingShare = !deficitMode && incomeTotal > 0 ? remaining / incomeTotal * 100 : 0
  let offset = remainingShare
  const remainingSegment = remainingShare > 0 ? (() => {
    const angle = remainingShare * Math.PI / 100 - Math.PI / 2
    return { name: 'Sisa pemasukan', amount: remaining, share: remainingShare, start: 0, color: REMAINING_COLOR, x: 60 + 45 * Math.cos(angle), y: 60 + 45 * Math.sin(angle) }
  })() : null
  const segments = expenses.map((item) => {
    const share = item.amount * compositionScale
    const start = offset
    offset += share
    const angle = (start + share / 2) * Math.PI / 50 - Math.PI / 2
    return { ...item, share, start, color: categoryColor(item.name), x: 60 + 45 * Math.cos(angle), y: 60 + 45 * Math.sin(angle) }
  })
  const donutSegments = remainingSegment ? [remainingSegment, ...segments] : segments
  return <section className="project-cash-summary" aria-label={`Ringkasan kas ${project.name}`}>
    <header className="project-cash-heading"><h2>Ringkasan kas</h2><p>Seluruh transaksi yang tercatat untuk Project ini.</p></header>
    <div className="project-cash-totals">
      <div><span>Kas masuk</span><strong className="positive">{IDR.format(totals.income)}</strong></div>
      <div><span>Kas keluar</span><strong className="negative">{IDR.format(totals.expense)}</strong></div>
      <div><span>Akumulasi</span><strong className={totals.net >= 0 ? 'positive' : 'negative'}>{IDR.format(totals.net)}</strong><small>Kas masuk − kas keluar</small></div>
    </div>
    <section className="project-contract-details" aria-label="Kontrak Project">
      {paymentError ? <p role="alert">{paymentError} <button type="button" onClick={() => void loadPayment()}>Coba lagi</button>{onReviewDocuments && <button type="button" onClick={onReviewDocuments}>Periksa dokumen</button>}</p> : paymentMismatch ? <p role="alert">Data pembayaran dan kas belum sinkron. <button type="button" onClick={() => { void (onRefresh ? onRefresh() : loadPayment()).catch(() => setPaymentError('Data belum dapat diperbarui. Coba lagi.')) }}>Muat ulang data</button></p> : paymentSummary ? <>
        <dl>
          <div><dt>Nilai kontrak</dt><dd>{paymentSummary.local_review_needed ? 'Perlu ditinjau' : paymentSummary.contract_total == null ? '—' : IDR.format(paymentSummary.contract_total)}</dd>{!paymentSummary.local_review_needed && onOpenContract && <button type="button" className="project-contract-action" onClick={onOpenContract}>{paymentSummary.contract_total == null ? 'Isi nilai kontrak' : 'Lihat kontrak'}</button>}</div>
          <div><dt>Sisa nilai kontrak</dt><dd>{paymentSummary.local_review_needed ? 'Perlu ditinjau' : paymentSummary.contract_outstanding == null ? '—' : IDR.format(paymentSummary.contract_outstanding)}</dd></div>
        </dl>
        {paymentSummary.local_review_needed && <p role="alert">Data kontrak atau pembayaran perlu diperiksa. {onReviewDocuments && <button type="button" onClick={onReviewDocuments}>Periksa dokumen</button>}</p>}
      </> : <p>Memuat rincian kontrak…</p>}
    </section>
    <div className="project-cash-sections">
      <div className="project-cash-comparison">
      <section className="project-cash-statement" aria-label="Rincian kas berdasarkan kategori">
        <header><div><h3>Rincian kas</h3><span>{project.company} · Seluruh periode</span></div><button type="button" className="icon-button project-cash-export" aria-label="Unduh Rincian Kas PDF" title="Unduh Rincian Kas PDF" disabled={exporting || !projectRows.length} onClick={() => void exportCashPdf()}><Download size={17} aria-hidden="true" /></button></header>
        {exportStatus && <p className="project-cash-export-status" role="status">{exportStatus}</p>}
        <div className="project-statement-scroll" role="region" aria-label="Tabel rincian kas" tabIndex={0}>
        <table className="project-statement-table">
          <colgroup><col className="statement-description" /><col className="statement-amount" /><col className="statement-amount" /></colgroup>
          <thead><tr><th scope="col">Uraian</th><th scope="col">Pemasukan</th><th scope="col">Pengeluaran</th></tr></thead>
          {statementGroups.map((section) => <tbody key={section.id}>
            <tr className="project-statement-section"><th scope="rowgroup" colSpan={3}>{section.title}</th></tr>
            {section.groups.length ? section.groups.map((item) => {
              const key = `${section.id}:${item.name}`
              const expanded = expandedCategories.has(key)
              return <Fragment key={key}>
                <tr className="project-statement-category"><th scope="row"><button type="button" aria-expanded={expanded} onClick={() => toggleCategory(key)}><ChevronDown size={16} aria-hidden="true" /><span>{item.name}<small>{item.rows.length} transaksi</small></span></button></th><td>{section.id === 'income' ? IDR.format(item.amount) : null}</td><td>{section.id === 'expense' ? IDR.format(item.amount) : null}</td></tr>
                {expanded && <tr className="project-statement-details"><td colSpan={3}><ul aria-label={`Transaksi ${item.name}`}>
                  {[...item.rows].sort((a, b) => b.transaction.date.localeCompare(a.transaction.date)).map(({ transaction: row, amount, feeOnly }) => <li key={row.id}><div><span>{row.notes || 'Transaksi tanpa keterangan'}</span><small>{dateLabel(row.date)}{!feeOnly && row.purchased_by ? ` · Dibeli oleh ${row.purchased_by}` : ''}</small></div><div>{section.id === 'income' && <span>{IDR.format(amount)}</span>}</div><div>{section.id === 'expense' && <><span>{IDR.format(amount)}</span>{!feeOnly && (row.admin_fee ?? 0) > 0 && <small>Termasuk biaya admin {IDR.format(row.admin_fee ?? 0)}</small>}</>}</div></li>)}
                </ul></td></tr>}
              </Fragment>
            }) : <tr className="project-statement-empty"><td colSpan={3}>{section.empty}</td></tr>}
            <tr className="project-statement-total"><th scope="row">{section.label}</th><td>{section.id === 'income' ? IDR.format(section.total) : null}</td><td>{section.id === 'expense' ? IDR.format(section.total) : null}</td></tr>
          </tbody>)}
          <tfoot>
            <tr className="project-statement-total"><th scope="row">Akumulasi kas</th><td colSpan={2}>{IDR.format(totals.net)}</td></tr>
            <tr className="project-statement-total"><th scope="row">{totals.investorRate > 0 ? 'Bagian investor (5% dari pemasukan)' : 'Bagian investor'}</th><td colSpan={2}>{totals.investorRate > 0 ? `${totals.investorShare > 0 ? '−' : ''}${IDR.format(totals.investorShare)}` : 'Tidak berlaku'}</td></tr>
            <tr className="project-statement-balance"><th scope="row">Laba bersih{totals.investorRate > 0 ? ' setelah investor' : ''}</th><td colSpan={2}>{IDR.format(totals.netAfterInvestor ?? totals.net)}</td></tr>
            <tr className="project-statement-total"><th scope="row">Margin laba</th><td colSpan={2}>{totals.income > 0 ? `${(((totals.netAfterInvestor ?? totals.net) / totals.income) * 100).toLocaleString('id-ID', { maximumFractionDigits: 2 })}%` : '—'}</td></tr>
          </tfoot>
        </table>
        </div>
      </section>
      <ProjectIdealSimulation projectId={project.id} income={totals.income} actualExpense={totals.expense} investorRate={totals.investorRate} expenses={expenses} storageMode={simulationStorage} api={api} session={session} />
      </div>
      <section className="project-cash-composition" aria-label="Komposisi kas Project">
        <header><h3>Komposisi kas</h3>{deficitMode && <small>Pengeluaran melebihi pemasukan</small>}</header>
        <div className="project-donut-wrap"><svg className="project-donut" viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="45" fill="none" stroke="var(--surface-muted)" strokeWidth="16" />{donutSegments.map((item) => <circle key={item.name} cx="60" cy="60" r="45" fill="none" stroke={item.color} strokeWidth="16" pathLength="100" strokeDasharray={`${item.share} ${100 - item.share}`} strokeDashoffset={-item.start} transform="rotate(-90 60 60)" />)}{donutSegments.filter((item) => item.share >= 8).map((item) => <text key={item.name} x={item.x} y={item.y} fill={labelColor(item.color)} className="project-donut-percent" textAnchor="middle" dominantBaseline="central">{formatShare(item.share)}</text>)}</svg><div className="project-donut-center">{deficitMode ? <><span>Defisit</span><strong className="negative">{IDR.format(deficit)}</strong><small>pengeluaran &gt; pemasukan</small></> : <><span>Kas masuk</span><strong>{IDR.format(incomeTotal)}</strong><small>{compositionEmpty ? 'belum ada kas' : 'seluruh periode'}</small></>}</div></div>
        {compositionEmpty ? <p className="project-donut-empty">Belum ada pemasukan atau pengeluaran.</p> : <ul className="project-donut-legend">
          {remainingSegment && <li><span className="project-donut-category"><i style={{ backgroundColor: remainingSegment.color }} aria-hidden="true" />Sisa pemasukan</span><span>{formatShare(remainingSegment.share)} <strong>{IDR.format(remainingSegment.amount)}</strong></span></li>}
          {segments.map((item) => <li key={item.name}><span className="project-donut-category"><i style={{ backgroundColor: item.color }} aria-hidden="true" />{item.name}</span><span>{formatShare(item.share)} <strong>{IDR.format(item.amount)}</strong></span></li>)}
        </ul>}
      </section>
    </div>

  </section>
}
