import { ArrowLeft, Ban, CheckCircle2, Landmark, Pencil, Plus, QrCode, RotateCcw, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'

import { actionProps, type ActionId } from './actionRegistry'
import DeleteConfirmationDialog from './DeleteConfirmationDialog'
import {
  NO_PROJECT_DOCUMENT_WRITES,
  projectStatusLabel,
  type ProductionProjectStatus,
  type ProjectDetailTab,
  type ProjectDocumentCapabilities,
  type ProjectRecord,
} from './projectDocuments'
import { visibleProjectStatus } from './projectStatus'
import ProjectPresensiQrDialog from './ProjectPresensiQrDialog'
import ProjectBrandMark from './ProjectBrandMark'

const TABS: Array<{ id: ProjectDetailTab; label: string }> = [
  { id: 'overview', label: 'Ringkasan' },
  { id: 'transactions', label: 'Transaksi' },
  { id: 'debts', label: 'Pinjaman' },
  { id: 'presensi', label: 'Presensi' },
  { id: 'documents', label: 'Quotation & Invoice' },
  { id: 'audit', label: 'Audit' },
]

const TAB_ACTION: Record<ProjectDetailTab, ActionId> = {
  overview: 'projects.tab-overview',
  transactions: 'projects.tab-transactions',
  debts: 'projects.tab-debts',
  profitability: 'projects.tab-profitability',
  presensi: 'projects.tab-presensi',
  documents: 'projects.tab-documents',
  audit: 'projects.tab-audit',
}

interface ProjectDetailWorkspaceProps {
  project: ProjectRecord
  tab: ProjectDetailTab
  onRouteChange: (route: { tab: ProjectDetailTab }) => void
  onBack: () => void
  transactions: ReactNode
  presensi: ReactNode
  documents: ReactNode
  overview?: ReactNode
  debts?: ReactNode
  profitability?: ReactNode
  showProfitabilityInOverview?: boolean
  audit?: ReactNode
  capabilities?: ProjectDocumentCapabilities
  onEdit?: (project: ProjectRecord) => void
  onAddTransaction?: (project: ProjectRecord) => void
  onOpenDebt?: (project: ProjectRecord) => void
  onStatusChange?: (status: ProductionProjectStatus) => void
  onDelete?: () => void
  busy?: boolean
  localReferralName?: string
  hideClientCompany?: boolean
  hideProfitabilityTab?: boolean
}

export default function ProjectDetailWorkspace({
  project: sourceProject,
  tab,
  onRouteChange,
  onBack,
  transactions,
  presensi,
  documents,
  overview,
  debts,
  profitability,
  showProfitabilityInOverview = true,
  audit,
  capabilities = NO_PROJECT_DOCUMENT_WRITES,
  onEdit,
  onAddTransaction,
  onOpenDebt,
  onStatusChange,
  onDelete,
  busy = false,
  localReferralName,
  hideClientCompany = false,
  hideProfitabilityTab = false,
}: ProjectDetailWorkspaceProps) {
  const project = sourceProject.status === 'planned'
    ? { ...sourceProject, status: visibleProjectStatus(sourceProject.status) }
    : sourceProject
  const canSeeProfitability = !hideProfitabilityTab && project.status === 'completed'
  const tabs: Array<{ id: ProjectDetailTab; label: string }> = canSeeProfitability
    ? [...TABS.slice(0, 2), { id: 'profitability', label: 'Laba Rugi' }, ...TABS.slice(2)]
    : TABS
  const activeTab: ProjectDetailTab = tab === 'profitability' && !canSeeProfitability ? 'overview' : tab
  const [verticalTabs, setVerticalTabs] = useState(() => window.matchMedia?.('(min-width: 901px)').matches ?? false)
  const [presensiQrOpen, setPresensiQrOpen] = useState(false)
  const [confirmCancel, setConfirmCancel] = useState(false)
  const activeTabRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const media = window.matchMedia?.('(min-width: 901px)')
    if (!media) return
    const update = () => setVerticalTabs(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  useEffect(() => {
    const active = activeTabRef.current
    const list = active?.parentElement
    if (!active || !list) return
    const left = active.offsetLeft
    const right = left + active.offsetWidth
    if (left < list.scrollLeft) list.scrollLeft = left
    else if (right > list.scrollLeft + list.clientWidth) list.scrollLeft = right - list.clientWidth
  }, [activeTab])
  const handleTabKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const tabs = [...event.currentTarget.parentElement!.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    const current = tabs.indexOf(event.currentTarget)
    const next = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? (current + 1) % tabs.length
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? (current - 1 + tabs.length) % tabs.length
        : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1
    if (next < 0) return
    event.preventDefault()
    tabs[next].focus()
    const nextTab = tabs[next].id.replace(/^project-/, '').replace(/-tab$/, '') as ProjectDetailTab
    if (nextTab !== activeTab) onRouteChange({ tab: nextTab })
  }

  const panel = activeTab === 'overview' ? <>
    {overview && <section aria-label="Ikhtisar Project">{overview}</section>}
    {showProfitabilityInOverview && profitability && <section aria-label="Profitabilitas dan arus kas">{profitability}</section>}
  </>
    : tab === 'transactions' ? transactions
      : tab === 'debts' ? debts
        : tab === 'profitability' ? profitability
          : tab === 'presensi' ? presensi
            : tab === 'documents' ? documents
              : audit

  return <section className="finance-page-stack project-detail-workspace">
    <header className="project-detail-head">
      <button type="button" className="secondary-button project-detail-back" onClick={onBack}><ArrowLeft size={17} /> Kembali ke Project</button>
      <div className="project-detail-identity">
        <div className="project-detail-copy"><div className="project-detail-title-row"><ProjectBrandMark company={project.company} /><div><p className="eyebrow">PROJECT</p>
          <h1>{project.name}</h1></div></div>
          <p>{project.company}{project.client_name ? ` · ${project.client_name}` : ''}{!hideClientCompany && project.client_company ? ` · ${project.client_company}` : ''}{localReferralName ? ` · Kerjasama dengan: ${localReferralName}` : ''}</p></div>

      </div>
      <div className="project-lifecycle-actions">
        {project.status === 'active' && tab === 'presensi' && <button type="button" className="secondary-button" onClick={() => setPresensiQrOpen(true)}><QrCode size={16} /> QR Presensi</button>}
        {tab === 'transactions' && (project.status === 'active' || project.status === 'completed') && onAddTransaction && <button type="button" className="primary-button" disabled={busy} onClick={() => onAddTransaction(project)} {...actionProps('projects.transaction-create')}><Plus size={16} /> Tambah transaksi</button>}
        {tab === 'debts' && onOpenDebt && <button type="button" className="primary-button" disabled={busy} onClick={() => onOpenDebt(project)} {...actionProps('projects.tab-debts')}><Landmark size={16} /> Buka Hutang</button>}
        {capabilities.projectWrites && onEdit && <button type="button" className="secondary-button" disabled={busy} onClick={() => onEdit(project)} {...actionProps('projects.edit')}><Pencil size={16} /> Ubah Project</button>}
      </div>
    </header>

    <section className="project-status-control" aria-label="Status Project">
      <div className="project-status-copy"><small>STATUS PROJECT</small><span className={`status-chip ${project.status}`}>{projectStatusLabel(project.status)}</span><p>{project.status === 'active' ? 'Project sedang berjalan dan transaksi dapat dicatat.' : project.status === 'completed' ? 'Project telah selesai. Transaksi susulan tetap dapat dicatat secara realtime.' : 'Project dibatalkan. Aktifkan kembali sebelum mencatat transaksi.'}</p></div>
      {capabilities.projectWrites ? <div className="project-status-actions">
        {project.status === 'active' && <button type="button" className="primary-button" disabled={busy} onClick={() => onStatusChange?.('completed')} {...actionProps('projects.status-change')}><CheckCircle2 size={16} /> Selesaikan Project</button>}
        {(project.status === 'completed' || project.status === 'cancelled') && <button type="button" className="primary-button" disabled={busy} onClick={() => onStatusChange?.('active')} {...actionProps('projects.status-change')}><RotateCcw size={16} /> Aktifkan Project</button>}
        {(project.status === 'active' || capabilities.hardDelete) && <details className="project-danger-actions">
          <summary>Tindakan berisiko</summary>
          <div>
            {project.status === 'active' && <button type="button" className="secondary-button danger" disabled={busy} onClick={() => setConfirmCancel(true)} {...actionProps('projects.status-change')}><Ban size={16} /> Batalkan Project</button>}
            {capabilities.hardDelete && <button type="button" className="secondary-button danger" disabled={busy} onClick={onDelete} {...actionProps('projects.delete')}><Trash2 size={16} /> Hapus Project permanen</button>}
          </div>
        </details>}
      </div> : <p className="write-disabled-note">Perubahan Project belum diaktifkan.</p>}
    </section>

    <div className="project-detail-tabs" role="tablist" aria-label={`Data ${project.name}`} aria-orientation={verticalTabs ? 'vertical' : 'horizontal'}>
      {tabs.map((item) => <button
        id={`project-${item.id}-tab`}
        ref={activeTab === item.id ? activeTabRef : undefined}
        key={item.id}
        type="button"
        role="tab"
        aria-label={item.label}
        aria-selected={activeTab === item.id}
        aria-controls={`project-${item.id}-panel`}
        tabIndex={activeTab === item.id ? 0 : -1}
        onKeyDown={handleTabKey}
        onClick={() => { if (item.id !== tab) onRouteChange({ tab: item.id }) }}
        {...actionProps(TAB_ACTION[item.id])}
      >{item.label}</button>)}
    </div>
    <p className="project-tabs-hint">Geser tab untuk melihat bagian lainnya <span aria-hidden="true">→</span></p>
    <div id={`project-${activeTab}-panel`} role="tabpanel" aria-labelledby={`project-${activeTab}-tab`} tabIndex={0} className={activeTab === 'transactions' ? 'project-transaction-detail' : undefined}>{panel}</div>
    {presensiQrOpen && project.status === 'active' && <ProjectPresensiQrDialog projectName={project.name} projectId={project.id} onClose={() => setPresensiQrOpen(false)} />}
    {confirmCancel && <DeleteConfirmationDialog confirmation={{ title: 'Batalkan Project?', description: 'Project akan ditandai dibatalkan.', details: [{ label: 'Project', value: project.name }], consequence: 'Project dapat diaktifkan kembali nanti.', confirmLabel: 'Batalkan Project', busyLabel: 'Memproses…', icon: <Ban size={21} aria-hidden="true" />, onConfirm: () => onStatusChange?.('cancelled') }} onClose={() => setConfirmCancel(false)} />}
  </section>
}

export type { ProjectDetailWorkspaceProps }
