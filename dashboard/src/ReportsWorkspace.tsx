import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, Eye, FileText, SlidersHorizontal } from 'lucide-react'

import { actionProps } from './actionRegistry'
import {
  CANONICAL_REPORT_TYPES,
  buildCanonicalReportDataset,
  canonicalDatasetHash,
  type CanonicalReportDataset,
  type CanonicalReportType,
} from './canonicalReports'
import {
  PROJECT_STATUSES,
  type CompanyId,
  type FinanceWorkspace,
  type ProjectStatus,
  type TransactionDirection,
  type TransactionScope,
  type WalletId,
} from './financeWorkspace'
import {
  availableReportOptions,
  buildReportModel,
  dateLabel,
  defaultReportFilters,
  projectStatusLabel,
  type ReportFilters,
} from './financeView'
import { useNotification } from './Notifications'

const REPORT_VIEW_KEY = 'hollawall-report-view-v1'
type StoredReportView = { filters?: Partial<ReportFilters>; reportType?: CanonicalReportType; extraOpen?: boolean }

function storedDate(value: unknown, fallback: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return fallback
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? value : fallback
}

function storedReportView(workspace: FinanceWorkspace): { filters: ReportFilters; reportType: CanonicalReportType; extraOpen: boolean } {
  const defaults = defaultReportFilters(workspace)
  try {
    const stored = JSON.parse(sessionStorage.getItem(REPORT_VIEW_KEY) ?? '{}') as StoredReportView
    const options = availableReportOptions(workspace)
    const filters = stored.filters ?? {}
    const choice = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T => typeof value === 'string' && allowed.includes(value as T) ? value as T : fallback
    return {
      filters: {
        dateFrom: storedDate(filters.dateFrom, defaults.dateFrom),
        dateTo: storedDate(filters.dateTo, defaults.dateTo),
        company: choice(filters.company, ['all', ...options.companies], defaults.company),
        projectId: choice(filters.projectId, ['all', ...options.projects.map((item) => item.id)], defaults.projectId),
        scope: choice(filters.scope, ['all', 'project', 'office'], defaults.scope),
        wallet: choice(filters.wallet, ['all', ...options.wallets], defaults.wallet),
        direction: choice(filters.direction, ['all', 'income', 'expense'], defaults.direction),
        projectStatus: choice(filters.projectStatus, ['all', ...PROJECT_STATUSES], defaults.projectStatus),
      },
      reportType: choice(stored.reportType, CANONICAL_REPORT_TYPES.map((item) => item.value), 'cashflow'),
      extraOpen: stored.extraOpen === true,
    }
  } catch {
    return { filters: defaults, reportType: 'cashflow', extraOpen: false }
  }
}

const dateTimeLabel = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) ? dateLabel(value) : new Intl.DateTimeFormat('id-ID', {
  day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta',
}).format(new Date(value)).replace(/\.(?=\d{2}$)/, ':')

function downloadBlob(bytes: BlobPart, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([bytes], { type }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  anchor.click()
  URL.revokeObjectURL(url)
}

const safeCsvCell = (value: string) => {
  const safe = /^[=+\-@]/.test(value) ? `'${value}` : value
  return `"${safe.replace(/"/g, '""')}"`
}

export function exportReportCsv(dataset: CanonicalReportDataset) {
  const rows = [dataset.headers, ...dataset.rows]
  const csv = `\uFEFF${rows.map((row) => row.map(safeCsvCell).join(',')).join('\r\n')}`
  downloadBlob(csv, `hollawall-${dataset.type}-${new Date().toISOString().slice(0, 10)}.csv`, 'text/csv;charset=utf-8')
}

export async function exportReportPdf(dataset: CanonicalReportDataset) {
  const [{ jsPDF }, autoTableModule] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const autoTable = autoTableModule.default
  const datasetHash = await canonicalDatasetHash(dataset)
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
  const width = doc.internal.pageSize.getWidth()
  doc.setFillColor(43, 41, 38)
  doc.rect(0, 0, width, 28, 'F')
  doc.setTextColor(255, 255, 255)
  doc.setFontSize(18)
  doc.setFont('helvetica', 'bold')
  doc.text('Hollawall Group', 14, 12)
  doc.setFontSize(10)
  doc.setFont('helvetica', 'normal')
  doc.text(dataset.title, 14, 20)
  doc.setTextColor(41, 40, 37)
  doc.setFontSize(8)
  const metadata = [
    `Dibuat: ${dateTimeLabel(dataset.generatedAt)}`,
    `Data sampai: ${dataset.dataThrough ? dateTimeLabel(dataset.dataThrough) : 'belum ada transaksi'}`,
    `Sumber: ${dataset.source}`,
    `Jumlah data: ${dataset.rows.length}`,
    `Dataset SHA-256: ${datasetHash}`,
    `Filter: ${dataset.scope.join(' · ')}`,
  ]
  doc.text(metadata, 14, 35)
  autoTable(doc, {
    startY: 63,
    head: [dataset.totals.map(([label]) => label)],
    body: [dataset.totals.map(([, value]) => value)],
    theme: 'grid', styles: { fontSize: 8, cellPadding: 2.5 }, headStyles: { fillColor: [75, 72, 66] },
  })
  autoTable(doc, {
    startY: (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 7,
    head: [dataset.headers], body: dataset.rows,
    theme: 'striped', styles: { fontSize: 7, cellPadding: 1.8, overflow: 'linebreak' },
    headStyles: { fillColor: [75, 72, 66] }, alternateRowStyles: { fillColor: [245, 243, 238] },
    didDrawPage: () => {
      doc.setFontSize(7)
      doc.setTextColor(100)
      doc.text(`Dataset ${datasetHash.slice(0, 16)}…`, 14, doc.internal.pageSize.getHeight() - 7)
      doc.text(`Halaman ${doc.getNumberOfPages()}`, width - 30, doc.internal.pageSize.getHeight() - 7)
    },
  })
  const bytes = doc.output('arraybuffer')
  const artifactHash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map((byte) => byte.toString(16).padStart(2, '0')).join('')
  const baseName = `hollawall-${dataset.type}-${new Date().toISOString().slice(0, 10)}`
  downloadBlob(bytes, `${baseName}.pdf`, 'application/pdf')
  return { bytes, datasetHash, artifactHash }
}

function Filters({ filters, setFilters, workspace, extraOpen, setExtraOpen }: { filters: ReportFilters; setFilters: (value: ReportFilters) => void; workspace: FinanceWorkspace; extraOpen: boolean; setExtraOpen: (value: boolean) => void }) {
  const options = availableReportOptions(workspace)
  const set = <K extends keyof ReportFilters>(key: K, value: ReportFilters[K]) => setFilters({ ...filters, [key]: value })
  return <section className="report-filter-panel">
    <header><SlidersHorizontal size={18} /><div><h3>Isi laporan</h3><p>Pilih periode dan Project.</p></div><button type="button" className="text-button" onClick={() => setFilters(defaultReportFilters(workspace))} {...actionProps('reports.filters-reset')}>Reset</button></header>
    <div className="report-filter-grid report-primary-filters">
      <label><span>Dari tanggal</span><input type="date" value={filters.dateFrom} onChange={(event) => set('dateFrom', event.target.value)} /></label>
      <label><span>Sampai tanggal</span><input type="date" min={filters.dateFrom} value={filters.dateTo} onChange={(event) => set('dateTo', event.target.value)} /></label>
      <label><span>Perusahaan</span><select value={filters.company} onChange={(event) => set('company', event.target.value as 'all' | CompanyId)}><option value="all">Semua perusahaan</option>{options.companies.map((item) => <option key={item}>{item}</option>)}</select></label>
      <label><span>Project</span><select value={filters.projectId} onChange={(event) => set('projectId', event.target.value)}><option value="all">Semua Project</option>{options.projects.map((item) => <option value={item.id} key={item.id}>{item.name} · {item.company}</option>)}</select></label>
    </div>
    <details className="report-extra-filters" open={extraOpen}><summary onClick={(event) => { event.preventDefault(); setExtraOpen(!extraOpen) }}>Filter tambahan</summary><div className="report-filter-grid">
      <label><span>Aktivitas</span><select value={filters.scope} onChange={(event) => set('scope', event.target.value as 'all' | TransactionScope)}><option value="all">Semua aktivitas</option><option value="project">Project</option><option value="office">Operasional kantor</option></select></label>
      <label><span>Dompet</span><select value={filters.wallet} onChange={(event) => set('wallet', event.target.value as 'all' | WalletId)}><option value="all">Semua dompet</option>{options.wallets.map((item) => <option key={item}>{item}</option>)}</select></label>
      <label><span>Jenis transaksi</span><select value={filters.direction} onChange={(event) => set('direction', event.target.value as 'all' | TransactionDirection)}><option value="all">Pemasukan & pengeluaran</option><option value="income">Pemasukan</option><option value="expense">Pengeluaran</option></select></label>
      <label><span>Status Project</span><select value={filters.projectStatus} onChange={(event) => set('projectStatus', event.target.value as 'all' | ProjectStatus)}><option value="all">Semua status</option>{PROJECT_STATUSES.map((item) => <option key={item} value={item}>{projectStatusLabel(item)}</option>)}</select></label>
    </div></details>
  </section>
}

export default function ReportsWorkspace({ workspace }: { workspace: FinanceWorkspace }) {
  const notify = useNotification()
  const initialView = useState(() => storedReportView(workspace))[0]
  const [filters, setFilters] = useState(initialView.filters)
  const [reportType, setReportType] = useState<CanonicalReportType>(initialView.reportType)
  const [extraOpen, setExtraOpen] = useState(initialView.extraOpen)
  const [exporting, setExporting] = useState(false)
  const exportLock = useRef(false)
  const scopeVersion = useRef(0)
  const [error, setError] = useState('')
  const [datasetHash, setDatasetHash] = useState('')
  const model = useMemo(() => buildReportModel(workspace, filters), [filters, workspace])
  const dataset = useMemo(() => buildCanonicalReportDataset(workspace, model, reportType), [model, reportType, workspace])
  const invalidRange = Boolean(filters.dateFrom && filters.dateTo && filters.dateFrom > filters.dateTo)
  useEffect(() => {
    try { sessionStorage.setItem(REPORT_VIEW_KEY, JSON.stringify({ filters, reportType, extraOpen })) } catch { /* Keep the report view in memory when session storage is unavailable. */ }
  }, [extraOpen, filters, reportType])
  useEffect(() => {
    let current = true
    setError('')
    setDatasetHash('')
    void canonicalDatasetHash(dataset).then((hash) => { if (current) setDatasetHash(hash) }).catch(() => { if (current) setDatasetHash('') })
    return () => { current = false; scopeVersion.current += 1 }
  }, [dataset])
  const exportCsv = () => {
    if (exportLock.current || !canExport) return
    exportLock.current = true
    setError('')
    try { exportReportCsv(dataset); notify('CSV diunduh.', 'success') }
    catch { setError('CSV belum bisa dibuat. Coba lagi.'); notify('CSV belum bisa dibuat. Coba lagi.', 'error') }
    finally { exportLock.current = false }
  }
  const exportPdf = async () => {
    if (exportLock.current || !canExport) return
    exportLock.current = true
    const version = scopeVersion.current
    setExporting(true)
    setError('')
    try {
      await exportReportPdf(dataset)
      if (version === scopeVersion.current) notify('PDF diunduh.', 'success')
    } catch {
      if (version === scopeVersion.current) { setError('PDF belum bisa dibuat. Coba lagi.'); notify('PDF belum bisa dibuat. Coba lagi.', 'error') }
    } finally {
      exportLock.current = false
      setExporting(false)
    }
  }
  const canExport = !invalidRange && dataset.rows.length > 0
  return <section className="finance-page-stack report-workspace">
    <header className="command-head"><div><h1>Laporan</h1><p>Pilih jenis dan periode, cek hasilnya, lalu unduh.</p></div></header>
    <label className="field"><span>Jenis laporan</span><select aria-label="Jenis laporan" value={reportType} onChange={(event) => setReportType(event.target.value as CanonicalReportType)}>{CANONICAL_REPORT_TYPES.map((item) => <option value={item.value} key={item.value}>{item.label}</option>)}</select></label>
    <Filters filters={filters} setFilters={setFilters} workspace={workspace} extraOpen={extraOpen} setExtraOpen={setExtraOpen} />
    {error && <p className="form-error" role="alert">{error}</p>}
    <section className="report-preview" aria-label="Pratinjau laporan">
      <header><div><span><Eye size={16} /> PRATINJAU LAPORAN</span><h2>{dataset.title}</h2><p>{dataset.rows.length} data · Sampai {dataset.dataThrough ? dateTimeLabel(dataset.dataThrough) : 'belum ada transaksi'}</p></div><div className="report-export-actions"><button className="secondary-button" disabled={!canExport || exporting} onClick={exportCsv} {...actionProps('reports.export-csv')}><Download size={16} /> Ekspor CSV</button><button className="primary-button" disabled={!canExport || exporting} onClick={exportPdf} {...actionProps('reports.export-pdf')}><Download size={17} /> {exporting ? 'Membuat PDF…' : 'Ekspor PDF'}</button></div></header>
      <div className="preview-scope" aria-label="Filter aktif">{dataset.scope.map((item) => <span key={item}>{item}</span>)}</div>
      <div className="preview-metrics">{dataset.totals.map(([label, value]) => <article key={label}><small>{label}</small><strong>{value}</strong></article>)}</div>
      <details className="report-provenance"><summary>Info data</summary><p>{dataset.source}</p><p>Dibuat {dateTimeLabel(dataset.generatedAt)} · SHA-256: {datasetHash || 'menghitung…'}</p></details>
      {invalidRange ? <div className="empty-report"><FileText size={26} /><strong>Tanggalnya terbalik.</strong><span>Tanggal mulai tidak boleh lewat dari tanggal akhir.</span></div> : dataset.rows.length ? <><p className="report-table-hint">Geser tabel untuk melihat kolom lain <span aria-hidden="true">→</span></p><div className="workspace-table-wrap" role="region" aria-label="Tabel pratinjau laporan" tabIndex={0}><table className="workspace-table preview-table"><thead><tr>{dataset.headers.map((header) => <th key={header}>{header}</th>)}</tr></thead><tbody>{dataset.rows.map((row, index) => <tr key={`${reportType}-${index}`}>{row.map((cell, cellIndex) => <td key={`${cellIndex}-${cell}`}>{cell}</td>)}</tr>)}</tbody></table></div></> : <div className="empty-report"><FileText size={26} /><strong>Tidak ada data yang cocok.</strong><span>Coba ganti periode atau filternya.</span></div>}
    </section>
  </section>
}
