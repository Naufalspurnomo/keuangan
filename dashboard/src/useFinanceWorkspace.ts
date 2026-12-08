import { useCallback, useEffect, useRef, useState } from 'react'

import {
  createDebt,
  createProject,
  createTransaction,
  deleteDebt,
  deleteProject,
  deleteTransaction,
  isFinanceWorkspace,
  linkLocalProjectPayment,
  seedFinanceWorkspace,
  updateDebt,
  updateProject,
  updateTransaction,
  type DebtInput,
  type FinanceWorkspace,
  type ProjectInput,
  type TransactionInput,
} from './financeWorkspace'
import { seedStressFinanceWorkspace, STRESS_FIXTURE_STORAGE_KEY, stressFinanceFixtureRequested } from './stressFinanceFixture'
import { localProjectHasDocuments } from './localProjectDocumentApi'

const STORAGE_KEY = 'hollawall-finance-demo-v3'
const LEGACY_PROJECT_COPY = 'Dapur pelatihan dan ruang demo.'
const PROJECT_COPY = 'Dapur pelatihan dan ruang presentasi.'
const LEGACY_RESET_COPY = 'Data demo dikembalikan ke kondisi awal'
const RESET_COPY = 'Data dikembalikan ke kondisi awal'

function workspaceStorageKey() {
  return stressFinanceFixtureRequested() ? STRESS_FIXTURE_STORAGE_KEY : STORAGE_KEY
}

function persistSeed(storageKey: string) {
  const seeded = storageKey === STRESS_FIXTURE_STORAGE_KEY ? seedStressFinanceWorkspace() : seedFinanceWorkspace()
  localStorage.setItem(storageKey, JSON.stringify(seeded))
  return seeded
}

function categoryFromDemoNotes(notes: string): string | null {
  const rules: Array<[string, RegExp]> = [
    ['Gaji', /\b(gaji|upah|honor|tukang|pekerja|tenaga kerja)\b/i],
    ['Konsumsi', /\b(konsumsi|makan|makanan|minum|minuman|snack)\b/i],
    ['Bonus', /\bbonus\b/i],
    ['Akomodasi', /\b(akomodasi|penginapan|transportasi|transport|tiket|biaya hotel|sewa hotel)\b/i],
    ['Alat', /\b(alat|peralatan|perkakas|sewa alat)\b/i],
    ['Bahan', /\b(bahan|material|cat|semen|kayu|pasir)\b/i],
  ]
  const matches = rules.filter(([, pattern]) => pattern.test(notes))
  return matches.length === 1 ? matches[0][0] : null
}

function loadWorkspace(storageKey: string) {
  const raw = localStorage.getItem(storageKey)
  if (raw === null) return persistSeed(storageKey)
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('Data demo tidak dapat dibaca. Data lama tidak dihapus; pulihkan dari cadangan sebelum melanjutkan.')
  }
  if (!isFinanceWorkspace(parsed)) throw new Error('Data demo tidak valid. Data lama tidak dihapus; pulihkan dari cadangan sebelum melanjutkan.')
    const needsSeedCategories = parsed.transactions.some((row) => row.scope === 'project' && (!row.category?.trim() || (row.direction === 'expense' && ['operasional project', 'bahan alat'].includes(row.category.trim().toLocaleLowerCase('id-ID')))))
    const fixture = storageKey === STRESS_FIXTURE_STORAGE_KEY ? seedStressFinanceWorkspace() : needsSeedCategories ? seedFinanceWorkspace() : null
    const seededRows = new Map(fixture?.transactions.map((row) => [row.id, row]) ?? [])
    const seededProjects = new Map(fixture?.projects.map((project) => [project.id, project]) ?? [])
    const projects = parsed.projects.map((project) => {
      const seed = storageKey === STRESS_FIXTURE_STORAGE_KEY ? seededProjects.get(project.id) : undefined
      const sameSeed = seed && seed.name === project.name && seed.client === project.client && seed.company === project.company && seed.started_on === project.started_on && seed.updated_at === project.updated_at && seed.status === project.status && seed.contract_value === project.contract_value && seed.notes === project.notes
      const referral = sameSeed && project.referral_name === undefined && seed.referral_name ? seed.referral_name : undefined
      if (project.notes !== LEGACY_PROJECT_COPY && !referral) return project
      return { ...project, ...(project.notes === LEGACY_PROJECT_COPY ? { notes: PROJECT_COPY } : {}), ...(referral ? { referral_name: referral } : {}) }
    })
    const audit = parsed.audit.map((event) => event.summary === LEGACY_RESET_COPY ? { ...event, summary: RESET_COPY } : event)
    const transactions = parsed.transactions.map((row) => {
      if (row.scope !== 'project') return row
      const seed = seededRows.get(row.id)
      let updated = row
      const legacyInstalment = row.direction === 'income' ? row.category?.trim().match(/^dp\s+([1-9]\d{0,2})$/i) : null
      if (legacyInstalment) updated = { ...row, category: `Tendon ${legacyInstalment[1]}` }
      else if (row.direction === 'expense' && ['operasional project', 'bahan alat'].includes(row.category?.trim().toLocaleLowerCase('id-ID') ?? '')) {
        const sameSeed = seed?.direction === row.direction && seed.project_id === row.project_id && seed.notes === row.notes
        updated = { ...row, category: sameSeed ? seed.category : categoryFromDemoNotes(row.notes) }
      } else if (!row.category?.trim() && seed) {
        updated = { ...row, category: seed.direction === row.direction ? seed.category : row.direction === 'income' ? 'DP' : 'Bahan' }
      }
      const sameSeed = storageKey === STRESS_FIXTURE_STORAGE_KEY && seed?.project_id === row.project_id && seed.direction === row.direction && seed.category === updated.category && seed.amount === row.amount && seed.date === row.date && seed.notes === row.notes && seed.updated_at === row.updated_at
      if (sameSeed && seed.purchased_by && row.purchased_by === undefined) return { ...updated, purchased_by: seed.purchased_by }
      return updated
    })
    const normalized = { ...parsed, projects, transactions, audit }
    if (projects.some((project, index) => project !== parsed.projects[index]) || transactions.some((row, index) => row !== parsed.transactions[index]) || audit.some((event, index) => event !== parsed.audit[index])) {
      try { localStorage.setItem(storageKey, JSON.stringify(normalized)) } catch { return normalized }
    }
    return normalized
}

export function useFinanceWorkspace(externalWorkspace?: Readonly<FinanceWorkspace>) {
  const readOnly = externalWorkspace !== undefined
  const storageKey = useRef(workspaceStorageKey())
  const [workspace, setWorkspaceState] = useState<FinanceWorkspace>(() => (externalWorkspace as FinanceWorkspace | undefined) ?? loadWorkspace(storageKey.current))
  const workspaceRef = useRef(workspace)
  useEffect(() => {
    if (!externalWorkspace) return
    workspaceRef.current = externalWorkspace as FinanceWorkspace
    setWorkspaceState(externalWorkspace as FinanceWorkspace)
  }, [externalWorkspace])
  const setWorkspace = useCallback((updater: (current: FinanceWorkspace) => FinanceWorkspace) => {
    if (readOnly) throw new Error('Workspace live hanya baca.')
    const base = workspaceRef.current
    const raw = localStorage.getItem(storageKey.current)
    if (raw === null) throw new Error('Data demo tidak tersedia. Muat ulang halaman sebelum mencoba lagi.')
    let latest: unknown
    try { latest = JSON.parse(raw) } catch { throw new Error('Data demo tidak dapat dibaca. Perubahan tidak disimpan.') }
    if (!isFinanceWorkspace(latest)) throw new Error('Data demo tidak valid. Perubahan tidak disimpan.')
    const proposed = updater(base)
    for (const key of ['projects', 'transactions', 'debts'] as const) {
      const before = new Map(base[key].map((row) => [row.id, JSON.stringify(row)]))
      const after = new Map(proposed[key].map((row) => [row.id, JSON.stringify(row)]))
      const current = new Map(latest[key].map((row) => [row.id, JSON.stringify(row)]))
      for (const [id, value] of before) {
        if (after.get(id) !== value && current.get(id) !== value) throw new Error('Data ini berubah di tab lain. Muat ulang halaman sebelum menyimpan lagi.')
      }
    }
    const next = raw === JSON.stringify(base) ? proposed : updater(latest)
    localStorage.setItem(storageKey.current, JSON.stringify(next))
    workspaceRef.current = next
    setWorkspaceState(next)
    return next
  }, [readOnly])

  return {
    workspace: (externalWorkspace as FinanceWorkspace | undefined) ?? workspace,
    readOnly,
    addProject: (input: ProjectInput) => setWorkspace((current) => createProject(current, input)).projects.at(-1)!,
    editProject: (id: string, input: ProjectInput) => setWorkspace((current) => updateProject(current, id, input)),
    removeProject: (id: string) => {
      if (localProjectHasDocuments(id)) throw new Error('Project masih memiliki dokumen. Simpan Project agar riwayat dokumen tetap tersedia.')
      return setWorkspace((current) => deleteProject(current, id))
    },
    addTransaction: (input: TransactionInput) => setWorkspace((current) => createTransaction(current, input)),
    editTransaction: (id: string, input: TransactionInput) => setWorkspace((current) => updateTransaction(current, id, input)),
    linkProjectPayment: (id: string, invoiceId: string | null, allocationAmount?: number) => setWorkspace((current) => linkLocalProjectPayment(current, id, invoiceId, allocationAmount)),
    removeTransaction: (id: string) => setWorkspace((current) => deleteTransaction(current, id)),
    addDebt: (input: DebtInput) => setWorkspace((current) => createDebt(current, input)),
    editDebt: (id: string, input: DebtInput) => setWorkspace((current) => updateDebt(current, id, input)),
    removeDebt: (id: string) => setWorkspace((current) => deleteDebt(current, id)),
  }
}
