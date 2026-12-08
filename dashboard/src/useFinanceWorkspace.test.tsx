import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'

import { useFinanceWorkspace } from './useFinanceWorkspace'
import { seedFinanceWorkspace, type ProjectInput } from './financeWorkspace'
import { seedStressFinanceWorkspace, STRESS_FIXTURE_STORAGE_KEY } from './stressFinanceFixture'
import { createLocalProjectDocumentApis } from './localProjectDocumentApi'
import { createEmptyDocumentDraft } from './projectDocuments'

const project = (name: string): ProjectInput => ({
  name,
  company: 'Holla',
  status: 'active',
  started_on: '2026-10-01',
  completed_on: null,
  client: '',
  contract_value: null,
  notes: '',
})

describe('useFinanceWorkspace', () => {
  beforeEach(() => {
    localStorage.clear()
    window.history.replaceState(null, '', '/')
  })

  it('renders an updated live workspace immediately instead of mixing two snapshots', () => {
    const first = seedFinanceWorkspace()
    const second = { ...first, updated_at: '2030-01-01T00:00:00Z' }
    const observed: string[] = []
    const hook = renderHook(({ external }) => {
      const result = useFinanceWorkspace(external)
      observed.push(result.workspace.updated_at)
      return result
    }, { initialProps: { external: first } })
    observed.length = 0
    hook.rerender({ external: second })
    expect(observed.every((value) => value === second.updated_at)).toBe(true)
  })

  it('preserves changes made by another open tab before saving', () => {
    const first = renderHook(() => useFinanceWorkspace())
    const second = renderHook(() => useFinanceWorkspace())
    act(() => first.result.current.addProject(project('Tab A')))
    act(() => second.result.current.addProject(project('Tab B')))
    const stored = JSON.parse(localStorage.getItem('hollawall-finance-demo-v3')!)
    expect(stored.projects.map((item: { name: string }) => item.name)).toEqual(expect.arrayContaining(['Tab A', 'Tab B']))
  })

  it('rejects a stale edit when another tab changed the same project', () => {
    const first = renderHook(() => useFinanceWorkspace())
    const second = renderHook(() => useFinanceWorkspace())
    const old = first.result.current.workspace.projects[0]
    act(() => first.result.current.editProject(old.id, { ...old, name: 'Diubah tab A' }))
    expect(() => act(() => second.result.current.editProject(old.id, { ...old, name: 'Diubah tab B' }))).toThrow(/berubah di tab lain/)
    expect(JSON.parse(localStorage.getItem('hollawall-finance-demo-v3')!).projects.find((item: { id: string }) => item.id === old.id).name).toBe('Diubah tab A')
  })

  it('prevents deletion of a project that still has documents', async () => {
    const hook = renderHook(() => useFinanceWorkspace())
    let created: ReturnType<typeof hook.result.current.addProject>
    act(() => { created = hook.result.current.addProject(project('Dokumen tersimpan')) })
    const { documentApi, session } = createLocalProjectDocumentApis(() => hook.result.current.workspace)
    const draft = createEmptyDocumentDraft(created!.id, 'invoice', '2026-11-01')
    draft.lines[0] = { ...draft.lines[0], description: 'Termin', unit_price: 1000 }
    await documentApi.createDocument(draft).submit(session)
    expect(() => act(() => hook.result.current.removeProject(created!.id))).toThrow(/masih memiliki dokumen/)
    expect(hook.result.current.workspace.projects.some((item) => item.id === created!.id)).toBe(true)
  })

  it('does not overwrite an unreadable saved workspace', () => {
    const raw = '{broken local data'
    localStorage.setItem('hollawall-finance-demo-v3', raw)
    expect(() => renderHook(() => useFinanceWorkspace())).toThrow()
    expect(localStorage.getItem('hollawall-finance-demo-v3')).toBe(raw)
  })

  it('persists the version 3 local seed on first load', () => {
    renderHook(() => useFinanceWorkspace())

    const stored = JSON.parse(localStorage.getItem('hollawall-finance-demo-v3') ?? 'null')
    expect(stored?.version).toBe(3)
    expect(stored?.projects).toHaveLength(seedFinanceWorkspace().projects.length)
  })

  it('removes legacy visible labels when loading existing browser data', () => {
    const workspace = seedFinanceWorkspace()
    workspace.projects[0] = { ...workspace.projects[0], notes: 'Dapur pelatihan dan ruang demo.' }
    workspace.audit = [{ id: 'legacy-reset', action: 'reset', entity: 'workspace', entity_id: 'workspace', at: '2026-10-30T09:00:00.000Z', summary: 'Data demo dikembalikan ke kondisi awal' }]
    localStorage.setItem('hollawall-finance-demo-v3', JSON.stringify(workspace))

    const { result } = renderHook(() => useFinanceWorkspace())

    expect(result.current.workspace.projects[0].notes).toBe('Dapur pelatihan dan ruang presentasi.')
    expect(result.current.workspace.audit[0].summary).toBe('Data dikembalikan ke kondisi awal')
    expect(localStorage.getItem('hollawall-finance-demo-v3')).not.toMatch(/data demo|ruang demo/i)
  })

  it('serializes two mutations issued in the same React tick without losing either', () => {
    const { result } = renderHook(() => useFinanceWorkspace())
    const initial = result.current.workspace.projects.length
    act(() => {
      result.current.addProject(project('Mutasi Cepat A'))
      result.current.addProject(project('Mutasi Cepat B'))
    })
    expect(result.current.workspace.projects).toHaveLength(initial + 2)
    expect(result.current.workspace.projects.slice(-2).map((item) => item.name)).toEqual(['Mutasi Cepat A', 'Mutasi Cepat B'])
    expect(result.current.workspace.audit.map((event) => event.action)).toEqual(['create', 'create'])
  })

  it('loads the isolated 238 Project fixture when requested by URL', () => {
    window.history.replaceState(null, '', '/?fixture=stress#projects')

    const { result } = renderHook(() => useFinanceWorkspace())

    expect(result.current.workspace.projects).toHaveLength(238)
    expect(JSON.parse(localStorage.getItem(STRESS_FIXTURE_STORAGE_KEY) ?? 'null')?.projects).toHaveLength(238)
    expect(localStorage.getItem('hollawall-finance-demo-v3')).toBeNull()
  })

  it.each(['demo', 'stress'] as const)('fills only missing seeded %s categories without resetting edits', (fixture) => {
    const stress = fixture === 'stress'
    if (stress) window.history.replaceState(null, '', '/?fixture=stress')
    const storageKey = stress ? STRESS_FIXTURE_STORAGE_KEY : 'hollawall-finance-demo-v3'
    const workspace = stress ? seedStressFinanceWorkspace() : seedFinanceWorkspace()
    const first = workspace.transactions.find((row) => row.scope === 'project')!
    const second = workspace.transactions.find((row) => row.scope === 'project' && row.id !== first.id)!
    first.category = null
    first.notes = 'Catatan yang sudah diubah'
    second.category = 'Kategori pilihan sendiri'
    const custom = { ...first, id: 'custom-tx-user', category: null }
    workspace.transactions.push(custom)
    const originalAmounts = workspace.transactions.map((row) => row.amount)
    localStorage.setItem(storageKey, JSON.stringify(workspace))

    const { result } = renderHook(() => useFinanceWorkspace())
    const saved = JSON.parse(localStorage.getItem(storageKey)!)
    expect(result.current.workspace.transactions.find((row) => row.id === first.id)?.category).toBeTruthy()
    expect(saved.transactions.find((row: typeof first) => row.id === first.id).notes).toBe('Catatan yang sudah diubah')
    expect(saved.transactions.find((row: typeof second) => row.id === second.id).category).toBe('Kategori pilihan sendiri')
    expect(saved.transactions.find((row: typeof custom) => row.id === custom.id).category).toBeNull()
    expect(saved.transactions.map((row: typeof first) => row.amount)).toEqual(originalAmounts)
  })

  it.each(['demo', 'stress'] as const)('updates the retired expense category in saved %s demo data without changing transactions', (fixture) => {
    const stress = fixture === 'stress'
    if (stress) window.history.replaceState(null, '', '/?fixture=stress')
    const storageKey = stress ? STRESS_FIXTURE_STORAGE_KEY : 'hollawall-finance-demo-v3'
    const workspace = stress ? seedStressFinanceWorkspace() : seedFinanceWorkspace()
    const seededExpense = workspace.transactions.find((row) => row.scope === 'project' && row.direction === 'expense')!
    seededExpense.category = 'Operasional Project'
    seededExpense.notes = 'Bayar gaji pekerja'
    const customKnown = { ...seededExpense, id: 'custom-known', category: 'Operasional Project', notes: 'Bayar gaji pekerja', admin_fee: 5000 }
    const customUnknown = { ...seededExpense, id: 'custom-unknown', category: 'Operasional Project', notes: 'Pengeluaran lapangan' }
    workspace.transactions.push(customKnown, customUnknown)
    const original = workspace.transactions.map(({ category: _category, ...row }) => row)
    localStorage.setItem(storageKey, JSON.stringify(workspace))

    const { result, unmount } = renderHook(() => useFinanceWorkspace())
    expect(result.current.workspace.transactions.find((row) => row.id === seededExpense.id)?.category).toBe('Gaji')
    expect(result.current.workspace.transactions.find((row) => row.id === customKnown.id)?.category).toBe('Gaji')
    expect(result.current.workspace.transactions.find((row) => row.id === customUnknown.id)?.category).toBeNull()
    expect(result.current.workspace.transactions.map(({ category: _category, ...row }) => row)).toEqual(original)
    const saved = JSON.parse(localStorage.getItem(storageKey)!)
    expect(saved.transactions.some((row: typeof seededExpense) => row.category === 'Operasional Project')).toBe(false)
    unmount()
    const next = renderHook(() => useFinanceWorkspace())
    expect(next.result.current.workspace.transactions.find((row) => row.id === customUnknown.id)?.category).toBeNull()
  })

  it.each(['demo', 'stress'] as const)('updates old instalment and material labels in existing %s data without altering other fields', (fixture) => {
    if (fixture === 'stress') window.history.replaceState(null, '', '/?fixture=stress')
    const storageKey = fixture === 'stress' ? STRESS_FIXTURE_STORAGE_KEY : 'hollawall-finance-demo-v3'
    const workspace = fixture === 'stress' ? seedStressFinanceWorkspace() : seedFinanceWorkspace()
    const income = workspace.transactions.find((row) => row.scope === 'project' && row.direction === 'income')!
    const expense = workspace.transactions.find((row) => row.scope === 'project' && row.direction === 'expense')!
    const expectedExpense = expense.category
    income.category = 'DP 1'
    expense.category = 'Bahan Alat'
    const second = { ...income, id: 'custom-old-dp2', category: 'DP 2', notes: 'Pembayaran kedua', admin_fee: 1234 }
    const customMaterial = { ...expense, id: 'custom-material', category: 'Bahan Alat', notes: 'Beli cat' }
    const ambiguous = { ...expense, id: 'custom-ambiguous', category: 'Bahan Alat', notes: 'Pembelian bahan dan alat' }
    const initialPayment = { ...income, id: 'custom-dp', category: 'DP' }
    workspace.transactions.push(second, customMaterial, ambiguous, initialPayment)
    const original = workspace.transactions.map(({ category: _category, ...row }) => row)
    localStorage.setItem(storageKey, JSON.stringify(workspace))

    const { result, unmount } = renderHook(() => useFinanceWorkspace())
    const rows = result.current.workspace.transactions
    expect(rows.find((row) => row.id === income.id)?.category).toBe('Tendon 1')
    expect(rows.find((row) => row.id === second.id)?.category).toBe('Tendon 2')
    expect(rows.find((row) => row.id === initialPayment.id)?.category).toBe('DP')
    expect(rows.find((row) => row.id === expense.id)?.category).toBe(expectedExpense)
    expect(rows.find((row) => row.id === customMaterial.id)?.category).toBe('Bahan')
    expect(rows.find((row) => row.id === ambiguous.id)?.category).toBeNull()
    expect(rows.map(({ category: _category, ...row }) => row)).toEqual(original)
    unmount()
    const refreshed = renderHook(() => useFinanceWorkspace())
    expect(refreshed.result.current.workspace.transactions.find((row) => row.id === second.id)?.category).toBe('Tendon 2')
  })

  it('adds new stress fixture details only to untouched seeded rows', () => {
    window.history.replaceState(null, '', '/?fixture=stress')
    const workspace = seedStressFinanceWorkspace()
    const [originalProject, editedProject, customReferralProject] = workspace.projects.filter((item) => item.referral_name).slice(0, 3)
    const expectedReferral = originalProject.referral_name
    delete originalProject.referral_name
    delete editedProject.referral_name
    editedProject.notes = 'Catatan yang sudah saya ubah'
    customReferralProject.referral_name = 'Relasi sendiri'
    const [originalMaterial, editedMaterial, customBuyer] = workspace.transactions.filter((item) => item.purchased_by).slice(0, 3)
    const expectedBuyer = originalMaterial.purchased_by
    delete originalMaterial.purchased_by
    delete editedMaterial.purchased_by
    editedMaterial.notes = 'Catatan pembelian yang sudah diubah'
    customBuyer.purchased_by = 'Nama sendiri'
    const amounts = workspace.transactions.map((row) => [row.id, row.amount, row.admin_fee])
    localStorage.setItem(STRESS_FIXTURE_STORAGE_KEY, JSON.stringify(workspace))

    const { result } = renderHook(() => useFinanceWorkspace())
    expect(result.current.workspace.projects.find((item) => item.id === originalProject.id)?.referral_name).toBe(expectedReferral)
    expect(result.current.workspace.projects.find((item) => item.id === editedProject.id)?.referral_name).toBeUndefined()
    expect(result.current.workspace.projects.find((item) => item.id === customReferralProject.id)?.referral_name).toBe('Relasi sendiri')
    expect(result.current.workspace.transactions.find((item) => item.id === originalMaterial.id)?.purchased_by).toBe(expectedBuyer)
    expect(result.current.workspace.transactions.find((item) => item.id === editedMaterial.id)?.purchased_by).toBeUndefined()
    expect(result.current.workspace.transactions.find((item) => item.id === customBuyer.id)?.purchased_by).toBe('Nama sendiri')
    expect(result.current.workspace.transactions.map((row) => [row.id, row.amount, row.admin_fee])).toEqual(amounts)
  })
})
