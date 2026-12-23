import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ArrowDownUp,
  Bot,
  Building2,
  ClipboardCheck,
  DraftingCompass,
  Gauge,
  HandCoins,
  HardHat,
  Menu,
  Moon,
  NotebookTabs,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Sun,
  WalletCards,
  X,
  type LucideIcon,
} from 'lucide-react'

import AgentWorkspace from './AgentWorkspace'
import { DebtForm, TransactionForm } from './FinanceForms'
import DeleteConfirmationDialog, { type DeleteConfirmation } from './DeleteConfirmationDialog'
import { dateLabel, IDR } from './financeView'
import CanonicalTransactionMutationDialog, { type TransactionMutationDraft } from './CanonicalTransactionMutationDialog'
import CanonicalDebtMutationDialog, { latestDebtEvent, type DebtMutationDraft } from './CanonicalDebtMutationDialog'
import { CanonicalDebtCreateForm, CanonicalDebtRepaymentForm, type CanonicalDebtCreateInput } from './CanonicalDebtForms'
import { actionProps, type ActionId } from './actionRegistry'
import {
  CashflowWorkspacePage,
  DebtWorkspace,
  OfficeWorkspace,
  OverviewWorkspace,
  TransactionRows,

  WalletWorkspacePage,
} from './FinancePages'
import ProjectCommandCenter from './ProjectCommandCenter'
import ProjectCompleteDialog from './ProjectCompleteDialog'
import { ProjectAuditPanel, ProjectDebtPanel } from './ProjectContextPanels'
import ProjectDetailWorkspace from './ProjectDetailWorkspace'
import ProjectDocumentsWorkspace, { type RecentProjectPayment } from './ProjectDocumentsWorkspace'
import ProjectPresensiPanel from './ProjectPresensiPanel'
import PresensiWorkspace from './PresensiWorkspace'
import ProjectCashSummary from './ProjectCashSummary'
import ProjectTransactionTable from './ProjectTransactionTable'
import ProjectRecordForm from './ProjectRecordForm'

import ReportsWorkspace from './ReportsWorkspace'
import InboxReviewWorkspace from './InboxReviewWorkspace'
import type { CompanyId, FinanceDebt, FinanceProject, FinanceTransaction, FinanceWorkspace, ProjectInput, TransactionInput, TransactionFormInput, DebtInput, WalletId } from './financeWorkspace'
import { localPaymentAllocations, localPaymentAvailable } from './financeWorkspace'
import { snapshotFinanceWorkspace, type DashboardSnapshot } from './snapshot'
import { projectSnapshotIntegrity } from './projectSnapshotIntegrity'
import { useLiveSnapshot } from './liveSnapshotView'
import { createCanonicalTransactionMutation, createTransactionWriteAttempt, jakartaToday, loadTransactionWriteSession, type RecordedTransaction, type TransactionWritePayload, type TransactionWriteSession } from './transactionApi'
import { useFinanceWorkspace } from './useFinanceWorkspace'
import { NotificationProvider, useNotification } from './Notifications'
import hollawallLogo from './assets/hollawall-logo.png'
import { createProjectDocumentApi, type ProjectDocumentApi, type ProjectDocumentCommand, type ProjectDocumentSession, type ProjectListResult } from './projectDocumentApi'
import { createInboxReviewApi, type InboxReviewApi } from './inboxReviewApi'
import { canonicalDebtIdentity } from './debtRegistry'
import { normalizeCanonicalPair } from './transactionMappings'
import { createLocalProjectDocumentApis, localProjectHasDocuments, localTransactionHasReceipt } from './localProjectDocumentApi'
import { createLocalProjectEvidenceApi } from './localProjectEvidenceApi'
import { createProjectEvidenceApi } from './projectEvidenceApi'
import SheetsSyncStatus from './SheetsSyncStatus'
import TransactionEvidenceEditor from './TransactionEvidenceEditor'
import {
  LocalProjectPresensiPanel,
  localProjectInput,
  localProjectRecord,
  localProjectTransactionContext,
  localStatusProjectInput,
} from './localProjectParity'
import { createDebtAttempt, createDebtCorrectionAttempt, createDebtRepaymentAttempt, createDebtReversalAttempt } from './debtApi'
import { PendingWriteGuard, canonicalSignature } from './pendingWriteGuard'
import PendingWriteNotice from './PendingWriteNotice'
import {
  NO_PROJECT_DOCUMENT_WRITES,
  projectDocumentRoute,
  readProjectDocumentRoute,
  type ProjectDetailTab,
  type ProjectDocumentCapabilities,
  type ProjectDocumentRoute,
  type ProjectDraft,
  type ProjectRecord,
  type ProductionProjectStatus,
} from './projectDocuments'

type Page = 'overview' | 'cashflow' | 'wallets' | 'projects' | 'presensi' | 'office' | 'debts' | 'reports' | 'agent' | 'inbox-reviews'
type Modal =
  | { kind: 'project'; value?: FinanceProject }
  | { kind: 'complete-project'; value: FinanceProject }
  | { kind: 'transaction'; value?: FinanceTransaction; scope?: 'project' | 'office'; projectId?: string; paymentShortcut?: { invoiceId?: string; invoiceNumber?: string; amount?: number } }
  | { kind: 'debt'; value?: FinanceDebt; projectId?: string; borrower?: string }
  | null
const MOBILE_NAVIGATION_QUERY = '(max-width: 900px)'
const PAGES: Page[] = ['overview', 'cashflow', 'wallets', 'projects', 'presensi', 'office', 'debts', 'reports', 'agent', 'inbox-reviews']

function routeHash(page: Page, projectId?: string, detail?: Partial<ProjectDocumentRoute>) {
  if (page === 'projects' && projectId) return projectDocumentRoute({ projectId, tab: detail?.tab ?? 'transactions', document: detail?.document, type: detail?.type })
  return `#${page}`
}

interface AppRoute {
  page: Page
  projectId?: string
  tab?: ProjectDetailTab
  document?: string
  type?: ProjectDocumentRoute['type']
}

function currentRoute(): AppRoute {
  const [rawPage, rawQuery = ''] = window.location.hash.replace(/^#/, '').split('?')
  const params = new URLSearchParams(rawQuery)
  if (rawPage === 'transactions') {
    const projectId = params.get('project') || undefined
    const canonical = projectId ? `#projects?project=${encodeURIComponent(projectId)}` : '#projects'
    window.history.replaceState({ page: 'projects', projectId, scrollY: 0 }, '', canonical)
    return { page: 'projects', projectId, tab: 'transactions' }
  }
  const page = PAGES.includes(rawPage as Page) ? rawPage as Page : 'overview'
  if (page === 'projects') {
    const detail = readProjectDocumentRoute(window.location.hash)
    return { page, projectId: detail.projectId, tab: detail.tab, document: detail.document, type: detail.type }
  }
  return { page }
}

function prefersReducedMotion() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

const pageMeta: Record<Page, { eyebrow: string; title: string; copy: string }> = {
  overview: { eyebrow: 'DASHBOARD', title: 'Dashboard', copy: 'Posisi keuangan dari seluruh sumber data.' },
  cashflow: { eyebrow: 'KEUANGAN', title: 'Arus Kas', copy: 'Pemasukan dan pengeluaran per periode.' },
  wallets: { eyebrow: 'SUMBER DANA', title: 'Dompet', copy: 'Posisi CV HB, TX SBY, dan TX Bali.' },

  projects: { eyebrow: 'PROJECT', title: 'Project', copy: 'Kinerja Project per tahun, perusahaan, dan status.' },
  presensi: { eyebrow: 'KEHADIRAN', title: 'Presensi', copy: 'Waktu dalam WIB · Kantor dan project' },
  office: { eyebrow: 'KEBUTUHAN KANTOR', title: 'Operasional Kantor', copy: 'Biaya kantor yang terpisah dari Project.' },
  debts: { eyebrow: 'PERGERAKAN INTERNAL', title: 'Hutang', copy: 'Hutang antar-dompet tanpa mengubah kas konsolidasi.' },
  reports: { eyebrow: 'PELAPORAN', title: 'Laporan', copy: 'Filter, pratinjau, dan ekspor PDF.' },
  agent: { eyebrow: 'ASISTEN', title: 'Agent', copy: 'Tanya dan kerjakan keuangan kantor lewat percakapan.' },
  'inbox-reviews': { eyebrow: 'KOTAK MASUK', title: 'Perlu Ditinjau', copy: 'Pesan tahan gagal yang memerlukan keputusan owner.' },
}

function useMobileNavigation() {
  const [mobile, setMobile] = useState(() => window.matchMedia(MOBILE_NAVIGATION_QUERY).matches)
  useEffect(() => {
    const query = window.matchMedia(MOBILE_NAVIGATION_QUERY)
    const update = () => setMobile(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return mobile
}

function Sidebar({ active, open, mobile, collapsed, toggleCollapsed, close, navigate }: { active: Page; open: boolean; mobile: boolean; collapsed: boolean; toggleCollapsed: () => void; close: () => void; navigate: (page: Page) => void }) {
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (mobile && open) closeButtonRef.current?.focus() }, [mobile, open])
  const items: ReadonlyArray<readonly [Page, string, LucideIcon, string]> = [
    ['overview', 'Dashboard', Gauge, 'gauge'],
    ['cashflow', 'Arus Kas', ArrowDownUp, 'cash-transfer'],
    ['wallets', 'Dompet', WalletCards, 'wallet'],
    ['projects', 'Project', DraftingCompass, 'project-plan'],
    ['presensi', 'Presensi', ClipboardCheck, 'attendance'],
    ['office', 'Operasional Kantor', HardHat, 'operations'],
    ['debts', 'Hutang', HandCoins, 'debt'],
    ['reports', 'Laporan', NotebookTabs, 'report-book'],
    ['agent', 'Agent', Bot, 'agent'],
  ]
  const navAction: Record<Exclude<Page, 'inbox-reviews'>, ActionId> = {
    overview: 'nav.dashboard', cashflow: 'nav.cashflow', wallets: 'nav.wallets', projects: 'nav.projects', presensi: 'nav.presensi',
    office: 'nav.office', debts: 'nav.debts', reports: 'nav.reports', agent: 'nav.agent',
  }
  const hidden = mobile && !open
  return <>
    {mobile && open && <button type="button" className="mobile-overlay is-open" onClick={close} aria-label="Tutup navigasi" {...actionProps('shell.navigation-close')} />}
    <aside id="app-navigation" className={`sidebar ${open ? 'is-open' : ''}`} aria-hidden={hidden || undefined}>
      <div className="sidebar-head"><img src={hollawallLogo} alt="Hollawall" /><button ref={closeButtonRef} tabIndex={hidden ? -1 : 0} className="icon-button mobile-only" onClick={close} aria-label="Tutup navigasi" {...actionProps('shell.navigation-close')}><X size={20} /></button></div>
      <div className="workspace-switch" title={collapsed && !mobile ? 'Hollawall Group' : undefined}><Building2 size={18} aria-hidden="true" /><span><small>Ruang kerja</small>Hollawall Group</span></div>
      <nav aria-label="Menu utama">{items.map(([key, label, Icon, iconName]) => <button type="button" tabIndex={hidden ? -1 : 0} key={key} className={active === key ? 'active' : ''} aria-label={label} title={collapsed && !mobile ? label : undefined} aria-current={active === key ? 'page' : undefined} onClick={() => { navigate(key); close() }} {...actionProps(navAction[key as Exclude<Page, 'inbox-reviews'>])}><Icon className="nav-glyph" size={21} strokeWidth={1.75} absoluteStrokeWidth data-nav-icon={iconName} aria-hidden="true" /><span>{label}</span></button>)}</nav>
      {!mobile && <div className="sidebar-bottom"><button type="button" className="sidebar-collapse" onClick={toggleCollapsed} aria-label={collapsed ? 'Perluas sidebar' : 'Perkecil sidebar'} aria-expanded={!collapsed} aria-controls="app-navigation" title={collapsed ? 'Perluas sidebar' : 'Perkecil sidebar'}>{collapsed ? <PanelLeftOpen size={19} aria-hidden="true" /> : <PanelLeftClose size={19} aria-hidden="true" />}</button></div>}
    </aside>
  </>
}

function ThemeToggle({ theme, setTheme }: { theme: string; setTheme: (theme: string) => void }) {
  const dark = theme === 'dark'
  return <button type="button" className="theme-toggle" onClick={() => setTheme(dark ? 'light' : 'dark')} aria-label={`Gunakan tema ${dark ? 'terang' : 'gelap'}`} aria-pressed={dark} title={`Tema ${dark ? 'gelap' : 'terang'}`} {...actionProps('shell.theme-toggle')}><Sun size={16} aria-hidden="true" /><span className={theme} aria-hidden="true" /><Moon size={16} aria-hidden="true" /></button>
}

function projectStatusInput(project: FinanceProject, status: 'active' | 'completed', completedOn: string | null): ProjectInput {
  return { name: project.name, company: project.company, status, started_on: project.started_on, completed_on: completedOn, client: project.client, client_company: project.client_company, referral_name: project.referral_name, client_address: project.client_address, client_contact: project.client_contact, contract_value: project.contract_value, notes: project.notes }
}

function localIsoDate() {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

function productionFinanceProject(project: ProjectRecord): FinanceProject {
  const wallet: WalletId = project.wallet === 'TX SBY(216)' ? 'TX SBY' : project.wallet === 'TX BALI(087)' ? 'TX Bali' : 'CV HB'
  const company: CompanyId = project.company === 'HOJJA'
    ? 'Hojja'
    : ['TEXTURIN-Surabaya', 'TX SBY'].includes(project.company)
      ? 'Texturin Surabaya'
      : ['TEXTURIN-Bali', 'TX BALI'].includes(project.company)
        ? 'Texturin Bali'
        : 'Holla'
  return {
    id: project.id,
    name: project.name,
    company,
    wallet,
    status: project.status,
    started_on: project.started_on,
    completed_on: project.completed_on,
    client: project.client_name,
    referral_name: project.referral_name,
    contract_value: null,
    notes: project.contract_notes,
    created_at: project.created_at,
    updated_at: project.updated_at,
    presensi_project_id: project.id,
    write_mapping: { wallet: project.wallet, company: project.company, project: project.id },
  }
}

function canonicalProjectWallet(project: ProjectRecord) {
  return normalizeCanonicalPair(project.wallet, project.company)?.wallet ?? null
}

function DemoAppContent({ suppliedWorkspace, liveSnapshot, liveSnapshotError, onRefreshSnapshot, liveWriteSession, liveWriteStatus, onCreateLiveTransaction, onMutateLiveTransaction, onCreateLiveDebt, onRepayLiveDebt, onMutateLiveDebt, projectApi, initialProjectLoad, inboxReviewApi, projectRouteAliases, forceReadOnly = false, topBanner }: { suppliedWorkspace?: Readonly<FinanceWorkspace>; liveSnapshot?: DashboardSnapshot; liveSnapshotError?: Error | null; onRefreshSnapshot?: () => Promise<void>; liveWriteSession?: TransactionWriteSession; liveWriteStatus?: string; onCreateLiveTransaction?: (input: TransactionFormInput) => Promise<RecordedTransaction>; onMutateLiveTransaction?: (row: FinanceTransaction, action: 'correction' | 'reversal', draft: TransactionMutationDraft) => Promise<{ readbackFailed: boolean }>; onCreateLiveDebt?: (input: CanonicalDebtCreateInput) => Promise<{ readbackFailed: boolean }>; onRepayLiveDebt?: (debt: FinanceDebt, amount: number, occurredOn: string, description: string) => Promise<{ readbackFailed: boolean }>; onMutateLiveDebt?: (debt: FinanceDebt, action: 'correction' | 'reversal', draft: DebtMutationDraft) => Promise<{ readbackFailed: boolean }>; projectApi?: ProjectDocumentApi; initialProjectLoad?: Promise<ProjectListResult> | null; inboxReviewApi?: InboxReviewApi; projectRouteAliases?: Readonly<Record<string, string>>; forceReadOnly?: boolean; topBanner?: ReactNode } = {}) {
  const finance = useFinanceWorkspace(suppliedWorkspace)
  const localWorkspaceRef = useRef(finance.workspace)
  localWorkspaceRef.current = finance.workspace
  const localDocuments = useMemo(() => createLocalProjectDocumentApis(() => localWorkspaceRef.current), [])
  const localEvidence = useMemo(() => createLocalProjectEvidenceApi(), [])
  const productionEvidence = useMemo(() => createProjectEvidenceApi(), [])
  const readOnly = finance.readOnly
  const canCreateTransactions = readOnly && liveWriteSession?.canonicalWritesEnabled === true && Boolean(onCreateLiveTransaction)
  const initialRoute = useRef(currentRoute()).current
  const [route, setRoute] = useState<AppRoute>(initialRoute)
  const { page: active, projectId: projectFilter } = route
  const [menuOpen, setMenuOpen] = useState(false)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try { return localStorage.getItem('hollawall-sidebar-collapsed') === 'true' } catch { return false }
  })
  const [modal, setModal] = useState<Modal>(null)
  const [recentPayment, setRecentPayment] = useState<RecentProjectPayment | null>(null)
  const contractReturnProject = useRef<string | null>(null)
  const [projectModal, setProjectModal] = useState<ProjectRecord | 'create' | null>(null)
  const [productionProjects, setProductionProjects] = useState<ProjectRecord[]>([])
  const [projectCapabilities, setProjectCapabilities] = useState<ProjectDocumentCapabilities>(NO_PROJECT_DOCUMENT_WRITES)
  const canMutateTransactions = readOnly
    && liveWriteSession?.canonicalWritesEnabled === true
    && projectCapabilities.transactionCorrections
    && projectCapabilities.transactionReversals
    && Boolean(onMutateLiveTransaction)
  const [projectDataLoading, setProjectDataLoading] = useState(Boolean(readOnly && projectApi))
  const [projectApiAvailable, setProjectApiAvailable] = useState(false)
  const [projectApiError, setProjectApiError] = useState('')
  const [projectBusy, setProjectBusy] = useState(false)
  const [transactionLifecycleBusyId, setTransactionLifecycleBusyId] = useState<string | null>(null)
  const [transactionMutationTarget, setTransactionMutationTarget] = useState<{ row: FinanceTransaction; action: 'correction' | 'reversal' } | null>(null)
  const [debtBusy, setDebtBusy] = useState(false)
  const [debtMutationTarget, setDebtMutationTarget] = useState<{ debt: FinanceDebt; action: 'correction' | 'reversal' } | null>(null)
  const [deleteConfirmation, setDeleteConfirmation] = useState<DeleteConfirmation | null>(null)
  const notify = useNotification()
  const setNotice = useCallback((message: string) => notify(message, 'success'), [notify])
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light')
  const mobile = useMobileNavigation()
  const previousMobile = useRef(mobile)
  const pendingScroll = useRef<number | null>(null)
  const activeProjectLoad = useRef<Promise<void> | null>(null)
  const prefetchedProjectLoad = useRef<Promise<ProjectListResult> | undefined>()
  const consumedProjectLoad = useRef<Promise<ProjectListResult> | null>(null)
  if (initialProjectLoad && initialProjectLoad !== consumedProjectLoad.current) {
    prefetchedProjectLoad.current ??= initialProjectLoad
  }
  const pendingProjectSave = useRef<{ signature: string; command: ProjectDocumentCommand<ProjectRecord>; creating: boolean; savedId?: string } | null>(null)
  const projectLoadSequence = useRef(0)
  const menuButtonRef = useRef<HTMLButtonElement>(null)
  const mainRef = useRef<HTMLElement>(null)
  const meta = pageMeta[active]
  const routeMotionKey = [route.page, route.projectId, route.tab, route.document, route.type].filter(Boolean).join(':')
  const [routeMotionAlt, setRouteMotionAlt] = useState(false)
  const resolvedProjectFilter = projectFilter ? projectRouteAliases?.[projectFilter] ?? projectFilter : undefined
  const selectedProject = resolvedProjectFilter ? finance.workspace.projects.find((project) => project.id === resolvedProjectFilter) : undefined
  const selectedLocalProjectRecord = selectedProject ? localProjectRecord(selectedProject) : undefined
  const localProjectRecords = useMemo(() => finance.workspace.projects.map(localProjectRecord), [finance.workspace.projects])
  const productionProject = resolvedProjectFilter ? productionProjects.find((project) => project.id === resolvedProjectFilter) : undefined
  const projectSession: ProjectDocumentSession = { csrfToken: liveWriteSession?.csrfToken ?? '', capabilities: projectCapabilities }
  const transactionProjects = useMemo(() => {
    const merged = new Map(finance.workspace.projects.map((project) => [project.id, localProjectTransactionContext(project)]))
    productionProjects.forEach((project) => merged.set(project.id, productionFinanceProject(project)))
    return [...merged.values()]
  }, [finance.workspace.projects, productionProjects])

  const loadProductionProjects = useCallback((force = false) => {
    if (!readOnly || !projectApi) return Promise.resolve()
    if (initialProjectLoad === null) return Promise.resolve()
    if (activeProjectLoad.current && !force) return activeProjectLoad.current
    if (force) {
      projectLoadSequence.current += 1
      activeProjectLoad.current = null
    }
    const sequence = ++projectLoadSequence.current
    setProjectDataLoading(true)
    setProjectApiError('')
    const prefetched = !force ? prefetchedProjectLoad.current : undefined
    const source = prefetched ?? projectApi.listProjects()
    if (prefetched) {
      prefetchedProjectLoad.current = undefined
      consumedProjectLoad.current = prefetched
    }
    const request = source
      .then((result) => {
        if (sequence !== projectLoadSequence.current) return
        const projects = result.projects.filter((project) => !project.archived_at)
        setProductionProjects(projects)
        const pending = pendingProjectSave.current
        if (pending?.savedId && projects.some((project) => project.id === pending.savedId)) {
          pendingProjectSave.current = null
          setProjectModal(null)
          setNotice(pending.creating ? 'Project tersimpan dan berhasil dipulihkan.' : 'Perubahan Project tersimpan dan berhasil dipulihkan.')
        }
        setProjectCapabilities(forceReadOnly ? NO_PROJECT_DOCUMENT_WRITES : result.capabilities)
        setProjectApiAvailable(true)
      })
      .catch((error: unknown) => {
        if (sequence !== projectLoadSequence.current) return
        setProjectCapabilities(NO_PROJECT_DOCUMENT_WRITES)
        setProjectApiError(error instanceof Error ? error.message : 'Data Project belum tersedia.')
      })
      .finally(() => {
        if (sequence === projectLoadSequence.current) setProjectDataLoading(false)
        if (activeProjectLoad.current === request) activeProjectLoad.current = null
      })
    activeProjectLoad.current = request
    return request
  }, [initialProjectLoad, projectApi, readOnly, forceReadOnly])

  useEffect(() => {
    void loadProductionProjects()
    return () => {
      projectLoadSequence.current += 1
      activeProjectLoad.current = null
    }
  }, [loadProductionProjects])
  useEffect(() => {
    if (!readOnly || !projectApi) return
    const refresh = () => { if (document.visibilityState === 'visible') void loadProductionProjects() }
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [loadProductionProjects, projectApi, readOnly])
  useEffect(() => { document.documentElement.dataset.theme = theme; localStorage.setItem('hollawall-theme', theme) }, [theme])
  useEffect(() => { try { localStorage.setItem('hollawall-sidebar-collapsed', String(sidebarCollapsed)) } catch { /* Preference remains available for this session. */ } }, [sidebarCollapsed])
  useEffect(() => { document.title = `${meta.title} — Hollawall` }, [meta.title])
  useEffect(() => { setRouteMotionAlt((current) => !current) }, [routeMotionKey])
  useEffect(() => {
    const scrollRestoration = window.history.scrollRestoration
    window.history.scrollRestoration = 'manual'
    if (!window.location.hash) window.history.replaceState({ page: initialRoute.page, projectId: initialRoute.projectId, scrollY: 0 }, '', routeHash(initialRoute.page, initialRoute.projectId))
    else if (!window.history.state?.page) window.history.replaceState({ ...window.history.state, page: initialRoute.page, projectId: initialRoute.projectId, scrollY: window.scrollY }, '', window.location.href)
    const restore = (event: PopStateEvent) => {
      const route = currentRoute()
      pendingScroll.current = Number(event.state?.scrollY ?? 0)
      setRoute(route)
      setMenuOpen(false)
    }
    window.addEventListener('popstate', restore)
    return () => {
      window.history.scrollRestoration = scrollRestoration
      window.removeEventListener('popstate', restore)
    }
  }, [])
  useEffect(() => {
    if (pendingScroll.current == null) return
    const top = pendingScroll.current
    let restoreFrame = 0
    const layoutFrame = window.requestAnimationFrame(() => {
      restoreFrame = window.requestAnimationFrame(() => {
        pendingScroll.current = null
        window.scrollTo({ top, behavior: 'auto' })
      })
    })
    return () => {
      window.cancelAnimationFrame(layoutFrame)
      if (restoreFrame) window.cancelAnimationFrame(restoreFrame)
    }
  }, [route])
  useEffect(() => {
    if (!mobile || !menuOpen) return
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') closeMenu() }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [mobile, menuOpen])
  useEffect(() => {
    if (previousMobile.current === mobile) return
    const focused = document.activeElement as HTMLElement | null
    const focusWasInNavigation = Boolean(focused?.closest('#app-navigation'))
    const focusWasMobileControl = Boolean(focused?.classList.contains('mobile-only') || focused?.classList.contains('mobile-overlay'))
    setMenuOpen(false)
    window.requestAnimationFrame(() => {
      if (mobile && focusWasInNavigation) menuButtonRef.current?.focus()
      if (!mobile && focusWasMobileControl) document.querySelector<HTMLElement>('#app-navigation nav [aria-current="page"]')?.focus()
    })
    previousMobile.current = mobile
  }, [mobile])
  useEffect(() => {
    const main = mainRef.current
    if (!main) return
    if (mobile && menuOpen) main.setAttribute('inert', '')
    else main.removeAttribute('inert')
  }, [mobile, menuOpen])
  useEffect(() => {
    if (active !== 'projects' || !projectFilter || projectDataLoading || selectedProject || productionProject) return
    window.history.replaceState({ page: 'projects', scrollY: 0 }, '', routeHash('projects'))
    setRoute({ page: 'projects' })
  }, [active, productionProject, projectDataLoading, projectFilter, selectedProject])

  const pushRoute = (page: Page, projectId?: string) => {
    if (active === page && projectFilter === projectId) return
    window.history.replaceState({ ...window.history.state, page: active, projectId: projectFilter, scrollY: window.scrollY }, '', window.location.href)
    window.history.pushState({ page, projectId, scrollY: 0, fromPage: active }, '', routeHash(page, projectId))
    setRoute({ page, projectId })
    window.requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' }))
  }
  const navigate = (page: Page) => { if (active !== page || projectFilter) pushRoute(page) }
  const openProjectDetail = (projectId: string) => pushRoute('projects', projectId)
  const setProjectDetailRoute = (detail: ProjectDocumentRoute) => {
    const next: AppRoute = { page: 'projects', projectId: detail.projectId, tab: detail.tab, document: detail.document, type: detail.type }
    window.history.replaceState({ ...window.history.state, ...next }, '', routeHash('projects', detail.projectId, detail))
    setRoute(next)
  }
  const backToProjects = () => {
    if (window.history.state?.fromPage === 'projects') {
      window.history.back()
      return
    }
    window.history.replaceState({ page: 'projects', scrollY: 0 }, '', routeHash('projects'))
    setRoute({ page: 'projects' })
    window.requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' }))
  }
  const closeMenu = () => { setMenuOpen(false); if (mobile) window.requestAnimationFrame(() => menuButtonRef.current?.focus()) }
  const commit = (action: () => void, success: string) => { if (readOnly) throw new Error('Data ini hanya dapat dilihat.'); action(); setNotice(success) }
  const safe = (action: () => void, success: string) => { try { commit(action, success) } catch (error) { notify(error instanceof Error ? error.message : 'Tindakan belum dapat diproses.', 'error') } }
  const saveProject = (input: ProjectInput) => {
    if (modal?.kind === 'project' && modal.value) return commit(() => finance.editProject(modal.value!.id, input), 'Project diperbarui.')
    if (readOnly) throw new Error('Data ini hanya dapat dilihat.')
    const created = finance.addProject(input)
    setNotice('Project aktif dibuat. Lanjutkan dengan mencatat transaksi Project.')
    pushRoute('projects', created.id)
  }
  const saveLocalProject = (draft: ProjectDraft & { referral_name?: string }) => {
    if (readOnly) throw new Error('Data ini hanya dapat dilihat.')
    if (modal?.kind === 'project' && modal.value) {
      finance.editProject(modal.value.id, localProjectInput(draft, modal.value))
      setModal(null)
      setNotice('Project diperbarui.')
      return
    }
    const created = finance.addProject(localProjectInput(draft))
    setModal(null)
    setNotice('Project aktif dibuat. Lanjutkan dengan mencatat transaksi Project.')
    pushRoute('projects', created.id)
  }
  const completeProject = (input: ProjectInput) => modal?.kind === 'complete-project'
    && commit(() => finance.editProject(modal.value.id, input), 'Project diselesaikan.')
  const completeProjectNow = (project: FinanceProject) => {
    const latestTransaction = finance.workspace.transactions.filter((row) => row.project_id === project.id).reduce((latest, row) => row.date > latest ? row.date : latest, project.started_on)
    const completedOn = [localIsoDate(), project.started_on, latestTransaction].sort().at(-1)!
    safe(() => finance.editProject(project.id, projectStatusInput(project, 'completed', completedOn)), 'Project diselesaikan.')
  }
  const reactivateProject = (project: FinanceProject) => safe(() => finance.editProject(project.id, projectStatusInput(project, 'active', null)), 'Project diaktifkan kembali.')
  const changeLocalProjectStatus = (status: ProductionProjectStatus) => {
    if (!selectedProject) return
    const latestTransaction = finance.workspace.transactions.filter((row) => row.project_id === selectedProject.id).reduce((latest, row) => row.date > latest ? row.date : latest, selectedProject.started_on)
    const completedOn = status === 'completed' ? [localIsoDate(), selectedProject.started_on, latestTransaction].sort().at(-1)! : null
    const notice = status === 'completed' ? 'Project diselesaikan.' : status === 'active' ? 'Project diaktifkan kembali.' : 'Project dibatalkan.'
    safe(() => finance.editProject(selectedProject.id, localStatusProjectInput(selectedProject, status, completedOn)), notice)
  }
  const saveTransaction = (input: TransactionFormInput) => {
    if (readOnly) {
      if (!canCreateTransactions || !onCreateLiveTransaction) throw new Error('Pencatatan transaksi belum tersedia.')
      return onCreateLiveTransaction(input).then((result) => {
        notify(result.authority === 'postgresql' ? 'Transaksi tersimpan.' : 'Transaksi tersimpan. Tampilan sedang diperbarui.', 'success')
        if (result.readback) {
          void result.readback.catch(() => notify('Transaksi sudah tercatat, tetapi data terbaru belum dapat dimuat. Muat ulang halaman; jangan kirim transaksi yang sama lagi.', 'error', { persistent: true, source: 'transaction-readback' }))
        }
      })
    }
    if (modal?.kind === 'transaction' && modal.paymentShortcut && !modal.value) {
      const savePayment = async () => {
        let localInput = input
        if (input.contract_payment?.invoice_id && input.project_id) {
          const current = await localDocuments.documentApi.getPaymentSummary(input.project_id)
          const invoice = current.invoices.find((item) => item.invoice_id === input.contract_payment?.invoice_id)
          if (!invoice || invoice.outstanding <= 0 || current.local_review_needed) throw new Error('Invoice tidak tersedia untuk pembayaran. Tutup formulir dan periksa invoice kembali.')
          localInput = { ...input, contract_payment: { invoice_id: invoice.invoice_id, invoice_amount: Math.min(input.amount, invoice.outstanding) } }
        }
        const next = finance.addTransaction(localInput as TransactionInput)
        const created = next.transactions.at(-1)
        if (created?.contract_payment && created.direction === 'income' && created.project_id) setRecentPayment({ projectId: created.project_id, transactionId: created.id, invoiceId: created.contract_payment.invoice_id ?? undefined, amount: created.amount, receiptAmount: created.contract_payment.invoice_amount })
        setNotice('Transaksi ditambahkan.')
      }
      return savePayment()
    }
    if (modal?.kind === 'transaction' && modal.value?.project_id && localTransactionHasReceipt(modal.value.project_id, modal.value.id)) {
      throw new Error('Transaksi ini sudah digunakan pada kuitansi. Batalkan kuitansi terkait sebelum mengubah transaksi.')
    }
    return modal?.kind === 'transaction' && modal.value
      ? commit(() => finance.editTransaction(modal.value!.id, input as TransactionInput), 'Transaksi diperbarui.')
      : commit(() => finance.addTransaction(input as TransactionInput), 'Transaksi ditambahkan.')
  }
  const openTransactionMutation = (row: FinanceTransaction, action: 'correction' | 'reversal') => {
    if (!canMutateTransactions || !onMutateLiveTransaction || !row.canonical_transaction_id || !row.transaction_version) return
    if (transactionLifecycleBusyId) return
    setTransactionMutationTarget({ row, action })
  }
  const submitTransactionMutation = async (draft: TransactionMutationDraft) => {
    const target = transactionMutationTarget
    if (!target || !onMutateLiveTransaction) throw new Error('Transaksi yang dipilih sudah tidak tersedia.')
    setTransactionLifecycleBusyId(target.row.id)
    try {
      const result = await onMutateLiveTransaction(target.row, target.action, draft)
      setTransactionMutationTarget(null)
      notify(result.readbackFailed
        ? 'Perubahan sudah tersimpan, tetapi pembacaan ulang gagal. Muat ulang data; jangan kirim perubahan lagi.'
        : target.action === 'correction' ? 'Koreksi tercatat dan data diperbarui.' : 'Transaksi dihapus dan data diperbarui.', result.readbackFailed ? 'error' : 'success', result.readbackFailed ? { persistent: true, source: 'transaction-mutation-readback' } : undefined)
    } finally {
      setTransactionLifecycleBusyId(null)
    }
  }
  const saveDebt = (input: DebtInput) => modal?.kind === 'debt' && modal.value
    ? commit(() => finance.editDebt(modal.value!.id, input), 'Hutang diperbarui.')
    : commit(() => finance.addDebt(input), 'Hutang ditambahkan.')
  const saveLiveDebt = async (input: CanonicalDebtCreateInput) => {
    if (!onCreateLiveDebt) throw new Error('Pencatatan hutang belum tersedia.')
    setDebtBusy(true)
    try { const result = await onCreateLiveDebt(input); setModal(null); if (result.readbackFailed) notify('Hutang tersimpan, tetapi data belum dapat diperbarui. Muat ulang sebelum melanjutkan.', 'warning'); else setNotice('Hutang tersimpan dan data sudah diperbarui.') }
    finally { setDebtBusy(false) }
  }
  const repayLiveDebt = async (debt: FinanceDebt, amount: number, occurredOn: string, description: string) => {
    if (!onRepayLiveDebt) throw new Error('Pembayaran hutang belum tersedia.')
    setDebtBusy(true)
    try { const result = await onRepayLiveDebt(debt, amount, occurredOn, description); setModal(null); if (result.readbackFailed) notify('Pembayaran tersimpan, tetapi data belum dapat diperbarui. Muat ulang sebelum melanjutkan.', 'warning'); else setNotice('Pembayaran hutang tersimpan dan data sudah diperbarui.') }
    finally { setDebtBusy(false) }
  }
  const submitDebtMutation = async (draft: DebtMutationDraft) => {
    if (!debtMutationTarget || !onMutateLiveDebt) throw new Error('Hutang yang dipilih sudah tidak tersedia.')
    setDebtBusy(true)
    try {
      const result = await onMutateLiveDebt(debtMutationTarget.debt, debtMutationTarget.action, draft)
      setDebtMutationTarget(null)
      if (result.readbackFailed) notify('Perubahan hutang tersimpan, tetapi data belum dapat diperbarui. Muat ulang sebelum melanjutkan.', 'warning')
      else setNotice(debtMutationTarget.action === 'correction' ? 'Koreksi hutang tersimpan.' : 'Pembalikan hutang tersimpan.')
    } finally { setDebtBusy(false) }
  }
  const openDebtMutation = (debt: FinanceDebt, action: 'correction' | 'reversal') => {
    if (!debt.version || !latestDebtEvent(debt)) { notify('Riwayat hutang belum lengkap. Muat ulang data sebelum mengubahnya.', 'error'); return }
    setDebtMutationTarget({ debt, action })
  }
  const confirmDeleteTransaction = (row: FinanceTransaction) => {
    const project = finance.workspace.projects.find((item) => item.id === row.project_id)
    const hasReceipt = Boolean(row.project_id && localTransactionHasReceipt(row.project_id, row.id))
    setDeleteConfirmation({
      title: 'Hapus transaksi?',
      description: hasReceipt ? 'Transaksi ini sudah digunakan pada kuitansi.' : 'Periksa transaksi yang akan dihapus.',
      details: [
        { label: 'Keterangan', value: row.notes },
        { label: 'Jumlah', value: IDR.format(row.amount) },
        { label: 'Tanggal', value: dateLabel(row.date) },
        { label: 'Aktivitas', value: project?.name ?? 'Operasional Kantor' },
      ],
      consequence: hasReceipt ? 'Batalkan kuitansi terkait sebelum menghapus transaksi.' : 'Penghapusan akan memperbarui ringkasan dan laporan keuangan.',
      confirmLabel: 'Hapus transaksi',
      disabled: hasReceipt,
      onConfirm: () => safe(() => finance.removeTransaction(row.id), 'Transaksi dihapus.'),
    })
  }
  const confirmDeleteDebt = (debt: FinanceDebt) => setDeleteConfirmation({
    title: 'Hapus hutang?', description: 'Periksa catatan hutang yang akan dihapus.',
    details: [
      { label: 'Keterangan', value: debt.notes },
      { label: 'Peminjam', value: debt.borrower },
      { label: 'Pemberi dana', value: debt.lender },
      { label: 'Saldo terbuka', value: IDR.format(debt.amount - debt.repaid) },
    ],
    consequence: 'Saldo hutang internal akan diperbarui.', confirmLabel: 'Hapus hutang',
    onConfirm: () => safe(() => finance.removeDebt(debt.id), 'Hutang internal dihapus.'),
  })
  const confirmDeleteLocalProject = (project: FinanceProject, returnToList = false) => {
    const transactionCount = finance.workspace.transactions.filter((row) => row.project_id === project.id).length
    const debtCount = finance.workspace.debts.filter((row) => row.project_id === project.id).length
    let hasDocuments = false
    try { hasDocuments = localProjectHasDocuments(project.id) } catch (error) { notify(error instanceof Error ? error.message : 'Dokumen tidak dapat diperiksa.', 'error'); return }
    const blocked = transactionCount > 0 || debtCount > 0 || hasDocuments
    setDeleteConfirmation({
      title: 'Hapus Project?', description: blocked ? 'Project ini belum dapat dihapus.' : 'Project ini akan dihapus dari workspace.',
      details: [{ label: 'Project', value: project.name }, { label: 'Klien', value: project.client || '—' }, { label: 'Transaksi', value: `${transactionCount} transaksi` }, ...(debtCount ? [{ label: 'Pinjaman', value: `${debtCount} pinjaman` }] : []), ...(hasDocuments ? [{ label: 'Dokumen', value: 'Ada dokumen terkait' }] : [])],
      consequence: blocked ? 'Project dengan transaksi, pinjaman, atau dokumen terkait tidak dapat dihapus agar riwayatnya tetap tersedia.' : 'Tindakan ini menghapus Project dari daftar.',
      confirmLabel: 'Hapus Project', disabled: blocked,
      onConfirm: () => safe(() => { finance.removeProject(project.id); if (returnToList) backToProjects() }, `Project ${project.name} dihapus.`),
    })
  }
  const openProject = (project: FinanceProject) => pushRoute('projects', project.id)
  const openProjectByName = (name: string) => {
    const project = finance.workspace.projects.find((item) => item.name === name)
    if (project) openProject(project)
  }
  const refreshAfterProjectMutation = async () => {
    if (!onRefreshSnapshot) return true
    try {
      await onRefreshSnapshot()
      return true
    } catch {
      notify('Project tersimpan, tetapi ringkasan Dashboard belum dapat diperbarui. Muat ulang sebelum mengambil keputusan.', 'warning', { persistent: true, source: 'project-snapshot-readback' })
      return false
    }
  }

  /** The Agent can change projects too, so both the snapshot and the registry reload. */
  const refreshAfterAgent = () => {
    void onRefreshSnapshot?.().catch(() => notify('Data tersimpan, tetapi angka di Dashboard belum diperbarui. Muat ulang halaman.', 'warning', { source: 'agent-readback' }))
    if (projectApi) void loadProductionProjects(true)
  }

  const saveProductionProject = async (draft: ProjectDraft) => {
    if (!projectApi) return
    setProjectBusy(true)
    try {
      const creating = projectModal === 'create'
      const signature = JSON.stringify({ creating, projectId: creating ? null : projectModal!.id, version: creating ? null : projectModal!.lock_version, draft })
      if (pendingProjectSave.current && pendingProjectSave.current.signature !== signature) {
        throw new Error('Hasil penyimpanan sebelumnya belum pasti. Ulangi data yang sama atau muat ulang Project sebelum mengubah isian.')
      }
      const command = pendingProjectSave.current?.command ?? (creating
        ? projectApi.createProject(draft)
        : projectApi.updateProject(projectModal!.id, draft, projectModal!.lock_version))
      pendingProjectSave.current ??= { signature, command, creating }
      if (!pendingProjectSave.current.savedId) {
        const saved = await command.submit(projectSession)
        pendingProjectSave.current.savedId = saved.id
      }
      const current = await projectApi.getProject(pendingProjectSave.current.savedId)
      await refreshAfterProjectMutation()
      pendingProjectSave.current = null
      projectLoadSequence.current += 1
      activeProjectLoad.current = null
      setProjectDataLoading(false)
      setProductionProjects((projects) => projects.some((project) => project.id === current.id)
        ? projects.map((project) => project.id === current.id ? current : project)
        : [current, ...projects])
      setProjectModal(null)
      if (creating) openProjectDetail(current.id)
      setNotice(creating ? 'Project aktif dibuat. Lanjutkan dengan mencatat transaksi Project.' : 'Project diperbarui.')
    } catch (error) {
      if (!pendingProjectSave.current?.savedId && !(error instanceof Error && 'uncertain' in error && error.uncertain)) pendingProjectSave.current = null
      throw error instanceof Error ? error : new Error('Project belum dapat disimpan.')
    } finally { setProjectBusy(false) }
  }
  const changeProductionProjectStatusById = async (projectId: string, status: ProductionProjectStatus) => {
    if (!projectApi || projectBusy) return
    const project = productionProjects.find((item) => item.id === projectId)
    if (!project) return
    setProjectBusy(true)
    try {
      const saved = await projectApi.setProjectStatus(project.id, status, project.lock_version).submit(projectSession)
      const current = await projectApi.getProject(saved.id)
      await refreshAfterProjectMutation()
      projectLoadSequence.current += 1
      activeProjectLoad.current = null
      setProjectDataLoading(false)
      setProductionProjects((projects) => projects.map((item) => item.id === current.id ? current : item))
      setNotice('Status Project diperbarui.')
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Status Project belum dapat diperbarui.', 'error')
    } finally { setProjectBusy(false) }
  }
  const changeProductionProjectStatus = async (status: ProductionProjectStatus) => {
    if (productionProject) await changeProductionProjectStatusById(productionProject.id, status)
  }
  const deleteProductionProjectById = (projectId: string) => {
    if (!projectApi || !projectCapabilities.hardDelete || projectBusy) return
    const project = productionProjects.find((item) => item.id === projectId)
    if (!project) return
    setDeleteConfirmation({
      title: 'Hapus Project permanen?',
      description: 'Project dan seluruh data turunannya akan dihapus permanen.',
      details: [{ label: 'Project', value: project.name }, { label: 'Klien', value: project.client_name || '—' }],
      consequence: 'Transaksi, dokumen, bukti, quotation, dan audit Project ini ikut dihapus. Tindakan ini tidak dapat dibatalkan dari dashboard.',
      confirmationWord: 'hapus', confirmLabel: 'Hapus permanen',
      onConfirm: async () => {
        setProjectBusy(true)
        try {
          await projectApi.deleteProject(project.id, 'hapus').submit(projectSession)
          await refreshAfterProjectMutation()
          setProductionProjects((projects) => projects.filter((item) => item.id !== project.id))
          await loadProductionProjects(true)
          pushRoute('projects')
          setNotice('Project dan seluruh data turunannya dihapus permanen.')
        } catch (error) {
          try {
            const reconciled = await projectApi.listProjects()
            const targetStillExists = reconciled.projects.some((item) => item.id === project.id)
            const projects = reconciled.projects.filter((item) => !item.archived_at)
            setProductionProjects(projects)
            setProjectCapabilities(reconciled.capabilities)
            if (!targetStillExists) {
              pushRoute('projects')
              setNotice('Project dan seluruh data turunannya dihapus permanen.')
              return
            }
          } catch {
            // Preserve the original command error when authoritative reconciliation is unavailable.
          }
          // Dialog tetap terbuka dan menampilkan alasannya agar dapat dicoba lagi.
          throw error instanceof Error ? error : new Error('Project belum dapat dihapus.')
        } finally { setProjectBusy(false) }
      },
    })
  }
  const deleteProductionProject = async () => {
    if (productionProject) await deleteProductionProjectById(productionProject.id)
  }
  const addAction = active === 'projects'
    ? { label: 'Tambah Project', run: () => readOnly ? setProjectModal('create') : setModal({ kind: 'project' } as Modal) }
    : active === 'office'
      ? { label: 'Biaya kantor', run: () => setModal({ kind: 'transaction', scope: 'office' } as Modal) }
      : active === 'debts'
        ? { label: 'Tambah hutang', run: () => setModal({ kind: 'debt' } as Modal) }
        : null
  const inProjectDetail = active === 'projects' && Boolean(selectedProject || productionProject)
  const showTopbarAdd = Boolean(addAction) && !inProjectDetail
    && ((!readOnly && ['projects', 'office', 'debts'].includes(active))
      || (canCreateTransactions && active === 'office'))

  const productionFinance = productionProject ? productionFinanceProject(productionProject) : null
  const productionProjectId = productionProject?.id
  const productionRows = useMemo(() => productionProjectId
    ? finance.workspace.transactions.filter((row) => row.project_id === productionProjectId)
    : [], [finance.workspace.transactions, productionProjectId])
  const productionTransactions = productionFinance
    ? <section className="recent-command"><ProjectTransactionTable
        key={productionFinance.id}
        project={productionFinance}
        rows={productionRows}
        projects={transactionProjects}
        evidenceApi={productionEvidence}
        session={projectSession}
        onCorrect={canMutateTransactions ? (row) => openTransactionMutation(row, 'correction') : undefined}
        onReverse={canMutateTransactions ? (row) => openTransactionMutation(row, 'reversal') : undefined}
        lifecycleBusyId={transactionLifecycleBusyId}
      /></section>
    : null
  const productionIntegrity = productionProject ? projectSnapshotIntegrity(productionProject, liveSnapshot, liveSnapshotError) : null
  const productionOverview = productionFinance && projectApi && productionIntegrity
    ? productionIntegrity.ok
      ? <ProjectCashSummary key={productionFinance.id} project={productionFinance} rows={productionRows} api={projectApi} simulationStorage="shared" session={projectSession} onRefresh={onRefreshSnapshot}
          onReviewDocuments={() => setProjectDetailRoute({ projectId: productionFinance.id, tab: 'documents' })}
          onOpenContract={() => { void projectApi.listDocuments(productionFinance.id).then(({ documents }) => {
            const contract = documents.find((item) => item.type === 'sales_order' && item.status === 'issued') ?? documents.find((item) => item.type === 'sales_order' && item.status === 'draft')
            if (contract) { contractReturnProject.current = productionFinance.id; setProjectDetailRoute({ projectId: productionFinance.id, tab: 'documents', document: contract.id }) }
            else setProjectDetailRoute({ projectId: productionFinance.id, tab: 'documents' })
          }).catch(() => notify('Kontrak belum dapat dibuka. Coba lagi.', 'error')) }} />
      : productionIntegrity.pending
        ? <section className="application-state" role="status"><div><h2>Memuat rincian kas</h2><p>Menunggu data keuangan terbaru dari server.</p></div></section>
        : <section className="application-state application-state-error" role="alert"><div><h2>Rincian kas perlu diperiksa</h2><p>{productionIntegrity.message}</p><button type="button" className="secondary-button" onClick={() => setProjectDetailRoute({ projectId: productionFinance.id, tab: 'transactions' })}>Lihat transaksi</button>{onRefreshSnapshot && <button type="button" className="secondary-button" onClick={() => void onRefreshSnapshot().catch(() => undefined)}>Muat ulang data</button>}</div></section>
    : null
  const localTransactions = selectedProject
    ? <section className="recent-command"><ProjectTransactionTable
        key={selectedProject.id}
        project={selectedProject}
        rows={finance.workspace.transactions.filter((row) => row.project_id === selectedProject.id)}
        projects={transactionProjects}
        evidenceApi={localEvidence}
        session={localDocuments.session}
        onEdit={(value) => setModal({ kind: 'transaction', value, projectId: selectedProject.id })}
        onDelete={confirmDeleteTransaction}
        onCorrect={undefined}
        onReverse={undefined}
      /></section>
    : null

  const content = active === 'projects' && projectDataLoading && !projectApiAvailable
    ? <section className="application-state" role="status"><span className="application-state-mark" aria-hidden="true" /><div><p className="eyebrow">DATA Project</p><h2>Memuat data Project</h2><p>Mengambil registry Project terbaru dari server.</p></div></section>
    : active === 'overview'
    ? <OverviewWorkspace onProject={openProjectDetail} workspace={finance.workspace} readOnly={readOnly} onOpenProjects={() => navigate('projects')} onAddProject={!readOnly ? () => setModal({ kind: 'project' }) : projectCapabilities.projectWrites ? () => setProjectModal('create') : undefined} onOpenOffice={() => navigate('office')} onOpenReviews={inboxReviewApi ? () => navigate('inbox-reviews') : undefined} />
    : active === 'cashflow' ? <CashflowWorkspacePage workspace={finance.workspace} onOpenProject={openProjectByName} />
      : active === 'wallets' ? <WalletWorkspacePage workspace={finance.workspace} onOpenProject={openProjectByName} />
        : active === 'presensi' ? <PresensiWorkspace localProjects={readOnly ? undefined : finance.workspace.projects} csrfToken={liveWriteSession?.csrfToken ?? ''} />
        : active === 'projects' && productionProject && projectApi ? <ProjectDetailWorkspace
            project={productionProject}
            localReferralName={productionProject.referral_name}
            hideClientCompany
            hideProfitabilityTab
            tab={route.tab ?? 'transactions'}
            onRouteChange={({ tab }) => setProjectDetailRoute({ projectId: productionProject.id, tab })}
            onBack={backToProjects}
            transactions={productionTransactions}
            overview={productionOverview}
            debts={productionFinance ? <ProjectDebtPanel project={productionFinance} workspace={finance.workspace} /> : null}
            presensi={<ProjectPresensiPanel project={productionProject} />}
            documents={<ProjectDocumentsWorkspace project={productionProject} api={projectApi} session={projectSession} route={{ projectId: productionProject.id, tab: route.tab ?? 'documents', document: route.document, type: route.type }} onRouteChange={setProjectDetailRoute} onCloseDocument={() => { const back = contractReturnProject.current === productionProject.id; contractReturnProject.current = null; setProjectDetailRoute({ projectId: productionProject.id, tab: back ? 'overview' : 'documents' }) }} onNotice={(message, kind = 'success') => notify(message, kind)} />}
            audit={productionFinance ? <ProjectAuditPanel project={productionFinance} workspace={finance.workspace} /> : null}
            capabilities={projectCapabilities}
            onEdit={setProjectModal}
            onAddTransaction={(productionProject.status === 'active' || productionProject.status === 'completed') && canCreateTransactions ? (project) => setModal({ kind: 'transaction', projectId: project.id }) : undefined}
            onOpenDebt={canonicalProjectWallet(productionProject) ? (project) => {
              const borrower = canonicalProjectWallet(project)!
              navigate('debts')
              setModal({ kind: 'debt', projectId: project.id, borrower })
            } : undefined}
            onStatusChange={changeProductionProjectStatus}
            onDelete={deleteProductionProject}
            busy={projectBusy}
          />
          : active === 'projects' && projectApiAvailable ? <ProjectCommandCenter
              workspace={{ ...finance.workspace, projects: productionProjects.map(productionFinanceProject) }}
              onAdd={() => setProjectModal('create')}
              onEdit={(project) => {
                const record = productionProjects.find((item) => item.id === project.id)
                if (record) setProjectModal(record)
              }}
              onComplete={(project) => void changeProductionProjectStatusById(project.id, 'completed')}
              onQuickComplete={(project) => void changeProductionProjectStatusById(project.id, 'completed')}
              onDelete={(project) => void deleteProductionProjectById(project.id)}
              onOpen={(project) => openProjectDetail(project.id)}
              readOnly={!projectCapabilities.hardDelete}
              canAdd={projectCapabilities.projectWrites}
              destructiveActionLabel="Hapus permanen"
              iconActions
              busy={projectBusy}
              headerAction={readOnly ? <div className="project-registry-refresh"><button type="button" className="secondary-button" onClick={() => void loadProductionProjects()} disabled={projectDataLoading} aria-label="Muat ulang Project"><RefreshCw size={16} /> {projectDataLoading ? 'Memuat Project…' : 'Muat ulang Project'}</button>{projectApiError && projectApiAvailable && <span role="alert">Pembaruan Project gagal: {projectApiError}. Registry terakhir tetap ditampilkan sebagai data lama, bukan sumber terbaru yang otoritatif.</span>}</div> : undefined}
            />
            : active === 'projects' && readOnly ? <section className="application-state application-state-error" role="alert"><div><p className="eyebrow">DATA Project</p><h2>Data Project belum tersedia</h2><p>{projectApiError || 'Layanan Project belum siap. Data snapshot tidak dipakai sebagai pengganti.'}</p><button className="primary-button" onClick={() => void loadProductionProjects()}>Coba lagi</button></div></section>
              : active === 'projects' && selectedProject && selectedLocalProjectRecord ? <ProjectDetailWorkspace
                  project={selectedLocalProjectRecord}
                  localReferralName={selectedProject.referral_name}
                  hideClientCompany
                  hideProfitabilityTab
                  tab={route.tab ?? 'transactions'}
                  onRouteChange={({ tab }) => { contractReturnProject.current = null; setProjectDetailRoute({ projectId: selectedProject.id, tab }) }}
                  onBack={backToProjects}
                  transactions={localTransactions}
                  overview={<ProjectCashSummary key={selectedProject.id} project={selectedProject} rows={finance.workspace.transactions.filter((row) => row.project_id === selectedProject.id)} api={localDocuments.documentApi} onReviewDocuments={() => setProjectDetailRoute({ projectId: selectedProject.id, tab: 'documents' })} onOpenContract={() => { void localDocuments.documentApi.listDocuments(selectedProject.id).then(({ documents }) => {
                    const contract = documents.find((item) => item.type === 'sales_order' && item.status === 'issued') ?? documents.find((item) => item.type === 'sales_order' && item.status === 'draft')
                    if (contract) { contractReturnProject.current = selectedProject.id; setProjectDetailRoute({ projectId: selectedProject.id, tab: 'documents', document: contract.id }) }
                    else notify('Kontrak belum dapat dibuka. Coba lagi.', 'error')
                  }).catch(() => notify('Kontrak belum dapat dibuka. Coba lagi.', 'error')) }} />}
                  debts={<ProjectDebtPanel project={selectedProject} workspace={finance.workspace} />}
                  showProfitabilityInOverview={false}
                  presensi={<LocalProjectPresensiPanel project={selectedProject} />}
                  documents={<ProjectDocumentsWorkspace
                    project={selectedLocalProjectRecord}
                    api={localDocuments.documentApi}
                    quotationApi={localDocuments.quotationApi}
                    session={localDocuments.session}
                    route={{ projectId: selectedProject.id, tab: route.tab ?? 'documents', document: route.document, type: route.type }}
                    onRouteChange={setProjectDetailRoute}
                    onNotice={(message, kind = 'success') => notify(message, kind)}
                    onRecordPayment={(selectedProject.status === 'active' || selectedProject.status === 'completed') ? (invoice) => setModal({ kind: 'transaction', projectId: selectedProject.id, paymentShortcut: { invoiceId: invoice?.invoice_id, invoiceNumber: invoice?.official_number, amount: invoice?.outstanding } }) : undefined}
                    recentPayment={recentPayment}
                    onDismissRecentPayment={() => setRecentPayment(null)}
                    quickIssueEnabled
                    paymentRevision={finance.workspace.updated_at}
                    onCloseDocument={() => {
                      const returnToOverview = contractReturnProject.current === selectedProject.id
                      contractReturnProject.current = null
                      setProjectDetailRoute({ projectId: selectedProject.id, tab: returnToOverview ? 'overview' : 'documents' })
                    }}
                    paymentCandidates={finance.workspace.transactions.filter((row) => row.project_id === selectedProject.id && row.direction === 'income' && localPaymentAvailable(row) > 0 && (!localTransactionHasReceipt(selectedProject.id, row.id) || localPaymentAllocations(row).length > 0))}
                    onLinkPayment={async (invoice, row) => {
                      try {
                        const current = finance.workspace.transactions.find((item) => item.id === row.id && item.project_id === selectedProject.id && item.direction === 'income')
                        if (!current || localPaymentAvailable(current) <= 0 || localPaymentAllocations(current).some((entry) => entry.invoice_id === invoice.invoice_id) || (localTransactionHasReceipt(selectedProject.id, row.id) && localPaymentAllocations(current).length === 0)) throw new Error('Pembayaran tidak lagi tersedia. Periksa transaksi lalu coba lagi.')
                        const summary = await localDocuments.documentApi.getPaymentSummary(selectedProject.id)
                        const latest = summary.invoices.find((item) => item.invoice_id === invoice.invoice_id)
                        if (!latest || latest.outstanding <= 0 || summary.local_review_needed) throw new Error('Invoice tidak tersedia untuk pembayaran. Periksa invoice lalu coba lagi.')
                        finance.linkProjectPayment(current.id, invoice.invoice_id, Math.min(localPaymentAvailable(current), latest.outstanding))
                        notify('Pembayaran terhubung ke invoice.', 'success')
                        return true
                      } catch (error) {
                        notify(error instanceof Error ? error.message : 'Pembayaran belum dapat dihubungkan.', 'error')
                        return false
                      }
                    }}
                  />}
                  audit={<ProjectAuditPanel project={selectedProject} workspace={finance.workspace} />}
                  capabilities={localDocuments.session.capabilities}
                  onEdit={() => setModal({ kind: 'project', value: selectedProject })}
                  onAddTransaction={(selectedProject.status === 'active' || selectedProject.status === 'completed') ? () => setModal({ kind: 'transaction', projectId: selectedProject.id }) : undefined}
                  onOpenDebt={() => {
                    navigate('debts')
                    setModal({ kind: 'debt', projectId: selectedProject.id, borrower: selectedProject.wallet })
                  }}
                  onStatusChange={changeLocalProjectStatus}
                  onDelete={() => confirmDeleteLocalProject(selectedProject, true)}
                />
                : active === 'projects' ? <ProjectCommandCenter workspace={finance.workspace} onAdd={() => setModal({ kind: 'project' })} onEdit={(value) => setModal({ kind: 'project', value })} onComplete={(value) => setModal({ kind: 'complete-project', value })} onQuickComplete={completeProjectNow} onDelete={(value) => confirmDeleteLocalProject(value)} onOpen={openProject} readOnly={false} canAdd={false} iconActions />
            : active === 'office' ? <OfficeWorkspace workspace={finance.workspace} onAdd={() => setModal({ kind: 'transaction', scope: 'office' })} onEdit={(value) => setModal({ kind: 'transaction', value })} onDelete={confirmDeleteTransaction} onCorrect={canMutateTransactions ? (row) => openTransactionMutation(row, 'correction') : undefined} onReverse={canMutateTransactions ? (row) => openTransactionMutation(row, 'reversal') : undefined} lifecycleBusyId={transactionLifecycleBusyId} readOnly={readOnly} canCreateTransactions={canCreateTransactions} />
              : active === 'debts' ? <DebtWorkspace workspace={finance.workspace} onAdd={() => setModal({ kind: 'debt' })} onEdit={readOnly ? undefined : (value) => setModal({ kind: 'debt', value })} onDelete={readOnly ? undefined : confirmDeleteDebt} onRepay={readOnly && liveWriteSession?.debtWritesEnabled && onRepayLiveDebt ? (value) => setModal({ kind: 'debt', value }) : undefined} onCorrect={readOnly && liveWriteSession?.debtWritesEnabled && onMutateLiveDebt ? (debt) => openDebtMutation(debt, 'correction') : undefined} onReverse={readOnly && liveWriteSession?.debtWritesEnabled && onMutateLiveDebt ? (debt) => openDebtMutation(debt, 'reversal') : undefined} canCreate={!readOnly || Boolean(liveWriteSession?.debtWritesEnabled && onCreateLiveDebt)} />
                : active === 'agent' ? <AgentWorkspace workspace={finance.workspace} csrfToken={liveWriteSession?.csrfToken ?? ''} live={readOnly && !forceReadOnly} onDataChanged={refreshAfterAgent} />
                : active === 'inbox-reviews' && inboxReviewApi ? <InboxReviewWorkspace api={inboxReviewApi} csrfToken={liveWriteSession?.csrfToken ?? ''} readOnly={forceReadOnly} />
                  : <ReportsWorkspace workspace={finance.workspace} />

  return (
    <div className={`app-shell finance-workspace-shell${readOnly ? ' is-readonly' : ''}${sidebarCollapsed && !mobile ? ' sidebar-is-collapsed' : ''}`}>
      <Sidebar active={active} open={menuOpen} mobile={mobile} collapsed={sidebarCollapsed} toggleCollapsed={() => setSidebarCollapsed((value) => !value)} close={closeMenu} navigate={navigate} />
      <main id="main-content" ref={mainRef} className="main-canvas" aria-hidden={mobile && menuOpen ? true : undefined} tabIndex={-1}>
        {topBanner}
        <header className="topbar">
          <button ref={menuButtonRef} className="icon-button mobile-only" onClick={() => setMenuOpen(true)} aria-label="Buka navigasi" aria-controls="app-navigation" aria-expanded={mobile ? menuOpen : undefined} {...actionProps('shell.navigation-open')}><Menu size={21} /></button>
          <img className="mobile-header-logo" src={hollawallLogo} alt="Hollawall" />
          <div className="breadcrumbs"><span>Hollawall Group</span><b>/</b><strong>{productionProject?.name ?? selectedProject?.name ?? meta.title}</strong></div>
          <div className="topbar-actions">

            {showTopbarAdd && addAction && <button className="topbar-add" aria-label={addAction.label} onClick={addAction.run}><Plus size={16} /><span>{addAction.label}</span></button>}
            <SheetsSyncStatus sync={liveSnapshot?.meta.sheets_sync} />
            <ThemeToggle theme={theme} setTheme={setTheme} />
          </div>
        </header>
        <div className="content">
          {readOnly && liveSnapshotError && <section className="document-state-alert live-data-warning" role="alert"><strong>Data keuangan tidak terverifikasi.</strong> Pembaruan gagal: {liveSnapshotError.message}. Angka yang tampil adalah pembacaan terakhir, bukan data terbaru.</section>}
          {readOnly && !canCreateTransactions && !['inbox-reviews', 'presensi', 'agent'].includes(active) && <p className="form-error">{liveWriteStatus ?? 'Pencatatan transaksi belum tersedia.'}</p>}
          {!['overview', 'projects', 'reports', 'agent', 'inbox-reviews'].includes(active) && <header className="page-heading"><div><h1>{meta.title}</h1><p>{meta.copy}</p></div></header>}
          <div className={`workspace-route${routeMotionAlt ? ' is-motion-alt' : ''}`} data-page={route.page}>
            {content}
          </div>
        </div>
      </main>
      {!readOnly && modal?.kind === 'project' && <ProjectRecordForm localDemo project={modal.value ? localProjectRecord(modal.value) : undefined} clients={localProjectRecords} onSave={saveLocalProject} onClose={() => setModal(null)} />}
      {!readOnly && modal?.kind === 'complete-project' && <ProjectCompleteDialog project={modal.value} onSave={completeProject} onClose={() => setModal(null)} />}
      {(!readOnly || canCreateTransactions) && modal?.kind === 'transaction' && <TransactionForm projects={transactionProjects} transaction={modal.value} initialScope={modal.scope} initialDirection={modal.paymentShortcut ? 'income' : undefined} initialAmount={modal.paymentShortcut?.amount} initialNotes={modal.paymentShortcut?.invoiceNumber ? `Pembayaran ${modal.paymentShortcut.invoiceNumber}` : undefined} initialPaymentInvoiceId={modal.paymentShortcut?.invoiceId} lockedProjectId={modal.projectId} onSave={saveTransaction} onClose={() => setModal(null)} liveWrite={readOnly} canonicalProjectContext={!readOnly && (Boolean(modal.projectId) || modal.value?.scope === 'project' || modal.scope === 'project')} currentDate={readOnly ? jakartaToday() : undefined} evidenceApi={modal?.value?.project_id ? (readOnly ? productionEvidence : localEvidence) : undefined} evidenceSession={modal?.value?.project_id ? (readOnly ? projectSession : localDocuments.session) : undefined} />}
      {!readOnly && modal?.kind === 'debt' && <DebtForm debt={modal.value} project={finance.workspace.projects.find((project) => project.id === modal.projectId)} onSave={saveDebt} onClose={() => setModal(null)} />}
      {readOnly && modal?.kind === 'debt' && !modal.value && <CanonicalDebtCreateForm projects={transactionProjects} initialProjectId={modal.projectId} initialBorrower={modal.borrower} saving={debtBusy} onSave={saveLiveDebt} onClose={() => setModal(null)} />}
      {readOnly && modal?.kind === 'debt' && modal.value && <CanonicalDebtRepaymentForm debt={modal.value} saving={debtBusy} onSave={(amount, occurredOn, description) => repayLiveDebt(modal.value!, amount, occurredOn, description)} onClose={() => setModal(null)} />}
      {readOnly && transactionMutationTarget && <CanonicalTransactionMutationDialog evidenceEditor={transactionMutationTarget.row.project_id ? <TransactionEvidenceEditor row={transactionMutationTarget.row} api={productionEvidence} session={projectSession} /> : undefined} row={transactionMutationTarget.row} action={transactionMutationTarget.action} saving={transactionLifecycleBusyId === transactionMutationTarget.row.id} onSubmit={submitTransactionMutation} onClose={() => { if (!transactionLifecycleBusyId) setTransactionMutationTarget(null) }} />}
      {readOnly && debtMutationTarget && <CanonicalDebtMutationDialog debt={debtMutationTarget.debt} action={debtMutationTarget.action} saving={debtBusy} onSubmit={submitDebtMutation} onClose={() => { if (!debtBusy) setDebtMutationTarget(null) }} />}
      {deleteConfirmation && <DeleteConfirmationDialog confirmation={deleteConfirmation} onClose={() => setDeleteConfirmation(null)} />}
      {projectModal && <ProjectRecordForm project={projectModal === 'create' ? undefined : projectModal} clients={productionProjects} saving={projectBusy} onSave={saveProductionProject} onClose={() => setProjectModal(null)} />}
    </div>
  )
}

export function DemoApp(props: Parameters<typeof DemoAppContent>[0] = {}) {
  return <NotificationProvider><DemoAppContent {...props} /></NotificationProvider>
}

export default function App() {
  const fixture = new URLSearchParams(window.location.search).get('fixture')
  if (import.meta.env.DEV && (fixture === 'demo' || fixture === 'stress')) return <DemoApp />
  return <LiveDashboardApp forceReadOnly={import.meta.env.DEV} />
}

export function LiveDashboardApp({ forceReadOnly = false }: { forceReadOnly?: boolean } = {}) {
  return <NotificationProvider><LiveDashboardContent forceReadOnly={forceReadOnly} /></NotificationProvider>
}

function LiveDashboardContent({ forceReadOnly }: { forceReadOnly: boolean }) {
  const notify = useNotification()
  const state = useLiveSnapshot({ endpoint: '/admin/api/snapshot.php' })
  const projectApi = useMemo(() => createProjectDocumentApi(), [])
  const inboxReviewApi = useMemo(() => createInboxReviewApi(), [])
  const [initialProjectLoad, setInitialProjectLoad] = useState<Promise<ProjectListResult> | null>(null)
  const [writeSession, setWriteSession] = useState<TransactionWriteSession>()
  const [writeStatus, setWriteStatus] = useState('Memeriksa kemampuan pencatatan transaksi…')
  const pendingTransaction = useRef(new PendingWriteGuard('transaction-create'))
  const pendingMutation = useRef(new PendingWriteGuard('transaction-mutation'))
  const pendingDebt = useRef(new PendingWriteGuard('debt'))
  const currentSnapshot = state.status === 'ready' ? state.data : null
  const workspace = useMemo(() => currentSnapshot ? snapshotFinanceWorkspace(currentSnapshot) : null, [currentSnapshot])

  useEffect(() => {
    const request = projectApi.listProjects()
    void request.catch(() => undefined)
    setInitialProjectLoad(request)
  }, [projectApi])

  useEffect(() => {
    if (forceReadOnly) { setWriteStatus('Mode lokal hanya baca.'); return }
    const controller = new AbortController()
    loadTransactionWriteSession().then((session) => {
      if (controller.signal.aborted) return
      setWriteSession(session)
      setWriteStatus(session.canonicalWritesEnabled
        ? ''
        : 'Pencatatan transaksi belum tersedia sampai konfigurasi produksi diaktifkan.')
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return
      setWriteSession(undefined)
      setWriteStatus(error instanceof Error ? error.message : 'Pencatatan transaksi belum tersedia.')
    })
    return () => controller.abort()
  }, [forceReadOnly])

  const createLiveTransaction = async (input: TransactionFormInput) => {
    if (!writeSession?.canonicalWritesEnabled) throw new Error(writeStatus || 'Pencatatan transaksi belum tersedia.')
    if (!Number.isSafeInteger(input.amount) || input.amount <= 0) throw new Error('Jumlah harus berupa rupiah bulat lebih dari nol.')
    if (!input.wallet || !input.company || !input.category) throw new Error('Pilihan transaksi belum lengkap.')
    const description = input.notes
    if (!description || description !== description.trim() || description !== description.split(/\s+/).join(' ')) {
      throw new Error('Keterangan wajib diisi tanpa spasi berlebih di awal, akhir, atau tengah.')
    }
    if (/^[=+\-@]/.test(description)) throw new Error('Keterangan tidak boleh diawali =, +, -, atau @.')
    const projectId = input.scope === 'project' ? input.project_id?.trim() : null
    if (input.scope === 'project' && !projectId) throw new Error('Project ini belum tersedia untuk pencatatan.')
    const payload: TransactionWritePayload = {
      date: input.date,
      scope: input.scope,
      direction: input.direction === 'income' ? 'Pemasukan' : 'Pengeluaran',
      amount: input.amount,
      admin_fee: input.admin_fee ?? 0,
      ...(input.purchased_by ? { purchased_by: input.purchased_by } : {}),
      description,
      wallet: input.wallet,
      company: input.company,
      category: input.category,
      ...(input.scope === 'project' ? { project: projectId! } : {}),
    }
    const result = await pendingTransaction.current.submit(
      canonicalSignature(payload),
      (idempotencyKey) => createTransactionWriteAttempt(payload, { keyFactory: () => idempotencyKey }),
      writeSession,
    )
    return { ...result, readback: state.reload({ afterActive: true }).then(() => undefined) }
  }

  const mutateLiveTransaction = async (row: FinanceTransaction, action: 'correction' | 'reversal', draft: TransactionMutationDraft) => {
    if (!writeSession?.canonicalWritesEnabled || !row.canonical_transaction_id || !row.transaction_version) {
      throw new Error('Lifecycle transaksi belum tersedia.')
    }
    const input = {
      action,
      transactionId: row.canonical_transaction_id,
      expectedVersion: row.transaction_version,
      ...draft,
    }
    await pendingMutation.current.submit(
      canonicalSignature(input),
      (idempotencyKey) => createCanonicalTransactionMutation(input, { keyFactory: () => idempotencyKey }),
      writeSession,
    )
    try {
      await state.reload({ afterActive: true })
      return { readbackFailed: false }
    } catch {
      return { readbackFailed: true }
    }
  }

  const createLiveDebt = async (input: CanonicalDebtCreateInput) => {
    if (!writeSession?.debtWritesEnabled) throw new Error('Pencatatan hutang belum tersedia.')
    const lender = canonicalDebtIdentity(input.lender)
    const borrower = canonicalDebtIdentity(input.borrower)
    const payload = {
      lenderWalletId: lender.walletId,
      borrowerWalletId: borrower.walletId,
      lenderBusinessUnitId: lender.businessUnitId,
      borrowerBusinessUnitId: borrower.businessUnitId,
      projectId: input.projectId,
      principal: input.principal,
      occurredAt: `${input.occurredOn}T12:00:00+07:00`,
      dueAt: input.dueOn ? `${input.dueOn}T12:00:00+07:00` : null,
      description: input.description,
    }
    await pendingDebt.current.submit(
      canonicalSignature({ action: 'create', payload }),
      (idempotencyKey) => createDebtAttempt(payload, { keyFactory: () => idempotencyKey }),
      writeSession,
    )
    try { await state.reload({ afterActive: true }); return { readbackFailed: false } }
    catch { return { readbackFailed: true } }
  }

  const repayLiveDebt = async (debt: FinanceDebt, amount: number, occurredOn: string, description: string) => {
    if (!writeSession?.debtWritesEnabled || !debt.version) throw new Error('Pembayaran hutang belum tersedia.')
    const payload = {
      debtId: debt.id,
      expectedVersion: debt.version,
      amount,
      occurredAt: `${occurredOn}T12:00:00+07:00`,
      description,
    }
    await pendingDebt.current.submit(
      canonicalSignature({ action: 'repay', payload }),
      (idempotencyKey) => createDebtRepaymentAttempt(payload, { keyFactory: () => idempotencyKey }),
      writeSession,
    )
    try { await state.reload({ afterActive: true }); return { readbackFailed: false } }
    catch { return { readbackFailed: true } }
  }

  const mutateLiveDebt = async (debt: FinanceDebt, action: 'correction' | 'reversal', draft: DebtMutationDraft) => {
    if (!writeSession?.debtWritesEnabled || !debt.version) throw new Error('Lifecycle hutang belum tersedia.')
    const target = latestDebtEvent(debt)
    if (!target) throw new Error('Kejadian hutang yang dapat diubah tidak ditemukan.')
    const payload = { debtId: debt.id, eventId: target.id, expectedVersion: debt.version, occurredAt: `${draft.occurredOn}T12:00:00+07:00`, reason: draft.reason, ...(action === 'correction' ? { amount: draft.amount } : {}) }
    await pendingDebt.current.submit(
      canonicalSignature({ action, payload }),
      (idempotencyKey) => (action === 'correction'
        ? createDebtCorrectionAttempt(payload, { keyFactory: () => idempotencyKey })
        : createDebtReversalAttempt(payload, { keyFactory: () => idempotencyKey })),
      writeSession,
    )
    try { await state.reload({ afterActive: true }); return { readbackFailed: false } }
    catch { return { readbackFailed: true } }
  }

  if (state.status === 'loading') return <main className="application-state" role="status"><span className="application-state-mark" aria-hidden="true" /><div><p className="eyebrow">RUANG FINANSIAL</p><h1>Memuat data keuangan</h1><p>Menyiapkan posisi kas, Project, dan laporan terbaru.</p></div></main>
  if (state.status === 'error') return <main className="application-state application-state-error" role="alert"><div><p className="eyebrow">DATA PRODUKSI</p><h1>Data belum tersedia</h1><p>Periksa koneksi, lalu coba lagi.</p><button className="primary-button" onClick={() => void state.reload()}>Coba lagi</button></div></main>
  return workspace ? <DemoAppContent suppliedWorkspace={workspace} liveSnapshot={state.data} liveSnapshotError={state.error} onRefreshSnapshot={async () => { await state.reload({ afterActive: true }) }} liveWriteSession={writeSession} liveWriteStatus={writeStatus} onCreateLiveTransaction={createLiveTransaction} onMutateLiveTransaction={mutateLiveTransaction} onCreateLiveDebt={createLiveDebt} onRepayLiveDebt={repayLiveDebt} onMutateLiveDebt={mutateLiveDebt} projectApi={projectApi} initialProjectLoad={initialProjectLoad} inboxReviewApi={inboxReviewApi} forceReadOnly={forceReadOnly} topBanner={<PendingWriteNotice />} /> : null
}
