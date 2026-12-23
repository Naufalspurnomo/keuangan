import { useEffect, useRef, useState } from 'react'
import { useNotification } from './Notifications'
import { IDR } from './financeView'
import { investorShareFromIncome } from './financeWorkspace'
import { ProjectDocumentApiError, type IdealBasis, type IdealTargets, type ProjectDocumentApi, type ProjectDocumentCommand, type ProjectDocumentSession, type ProjectIdealTargets } from './projectDocumentApi'

type Ideal = 'A' | 'B' | 'C'
type Targets = IdealTargets
type Expense = { name: string; amount: number }

const blankTargets = (): Targets => ({ A: {}, B: {}, C: {} })
function basisView(basis: IdealBasis | null) {
  if (!basis) return { row: 'Kas masuk', share: 'pemasukan', note: 'Belum ada Quotation, sementara pakai kas masuk', provisional: true }
  const quotation = `Quotation v${basis.version}`
  if (basis.source === 'sales_order') return { row: 'Nilai kontrak', share: 'nilai kontrak', note: basis.number ? `Dari Sales Order ${basis.number}` : 'Dari Sales Order', provisional: false }
  if (basis.source === 'quotation_accepted') return { row: 'Nilai kontrak', share: 'nilai kontrak', note: `Dari ${quotation}, sudah deal`, provisional: false }
  return { row: 'Nilai Quotation', share: 'nilai Quotation', note: basis.source === 'quotation_draft' ? `Dari ${quotation}, masih draf` : `Dari ${quotation}, belum deal`, provisional: true }
}
const percent = (amount: number) => `${amount.toLocaleString('id-ID', { maximumFractionDigits: 1 })}%`

// Illustrative budgets only; an administrator can replace each value locally.
function exampleTargets(expenses: Expense[]): Targets {
  const rates: Record<string, [string, string, string]> = {
    bahan: ['30', '35', '37'], 'bahan alat': ['30', '35', '37'],
    akomodasi: ['15', '20', '22'], gaji: ['5', '10', '20'],
    konsumsi: ['3', '5', '7'], bonus: ['2', '3', '5'], alat: ['3', '5', '7'],
    'biaya admin pemasukan': ['0.5', '1', '2'],
  }
  const names = expenses.map((item) => item.name)
  const material = names.find((name) => name.toLocaleLowerCase('id-ID') === 'bahan alat') ?? names.find((name) => name.toLocaleLowerCase('id-ID') === 'bahan') ?? 'Bahan'
  const canonical = (name: string) => names.find((item) => item.trim().toLocaleLowerCase('id-ID') === name.toLocaleLowerCase('id-ID')) ?? name
  const keys = [...new Set([...names, material, canonical('Akomodasi'), canonical('Gaji')])]
  const result = blankTargets()
  const seen = new Set<string>()
  for (const name of keys) {
    const key = name.trim().toLocaleLowerCase('id-ID')
    if ((key === 'bahan' || key === 'bahan alat') && name !== material) continue
    if (seen.has(key)) continue
    const values = rates[key]
    if (!values) continue
    seen.add(key)
    result.A[name] = values[0]
    result.B[name] = values[1]
    result.C[name] = values[2]
  }
  return result
}

export default function ProjectIdealSimulation({ projectId, income: cashIncome, actualExpense, investorRate, expenses, storageMode = 'demo', api, session }: {
  projectId: string
  income: number
  actualExpense: number
  investorRate: number
  expenses: Expense[]
  storageMode?: 'demo' | 'temporary' | 'shared'
  api?: ProjectDocumentApi
  session?: ProjectDocumentSession
}) {
  const storageKey = `hollawall-demo-ideal-${projectId}`
  const notify = useNotification()
  const [ideal, setIdeal] = useState<Ideal>('B')
  const [editing, setEditing] = useState(false)
  const [saveError, setSaveError] = useState(false)
  const [sharedLoading, setSharedLoading] = useState(storageMode === 'shared')
  const [sharedError, setSharedError] = useState('')
  const [reloadSequence, setReloadSequence] = useState(0)
  const [sharedVersion, setSharedVersion] = useState(0)
  const [basis, setBasis] = useState<IdealBasis | null>(null)
  const [saving, setSaving] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [saved, setSaved] = useState(false)
  const previousTargets = useRef<Targets | null>(null)
  const pendingCommand = useRef<ProjectDocumentCommand<ProjectIdealTargets> | null>(null)
  const [targets, setTargets] = useState<Targets>(() => {
    if (storageMode !== 'demo') return blankTargets()
    try {
      const raw = localStorage.getItem(storageKey)
      if (raw) {
        const parsed = JSON.parse(raw)
        if (parsed && typeof parsed === 'object' && ['A', 'B', 'C'].every((key) => parsed[key] && typeof parsed[key] === 'object' && !Array.isArray(parsed[key]) && Object.values(parsed[key]).every((value) => typeof value === 'string'))) return parsed as Targets
      }
    } catch { /* Keep the demo usable if stored targets cannot be read. */ }
    return blankTargets()
  })
  useEffect(() => {
    if (storageMode === 'shared' || !api?.getIdealTargets) return
    let active = true
    void api.getIdealTargets(projectId).then((result) => { if (active) setBasis(result.basis ?? null) }).catch(() => undefined)
    return () => { active = false }
  }, [api, projectId, storageMode])
  useEffect(() => {
    if (storageMode !== 'shared') return
    let active = true
    setSharedLoading(true)
    setSharedError('')
    if (!api) { setSharedLoading(false); setSharedError('Target simulasi belum bisa dimuat.'); return }
    void api.getIdealTargets(projectId).then((result) => {
      if (!active) return
      setTargets(result.targets)
      setBasis(result.basis ?? null)
      setSharedVersion(result.lock_version)
      setSharedLoading(false)
    }).catch(() => {
      if (!active) return
      setSharedLoading(false)
      setSharedError('Target simulasi belum bisa dimuat.')
    })
    return () => { active = false }
  }, [api, projectId, reloadSequence, storageMode])
  // The simulation plans from the agreed deal; real cash stays in the statement next to it.
  const base = basis?.amount ?? cashIncome
  const view = basisView(basis)
  const examples = exampleTargets(expenses)
  const savedTargets = { ...targets[ideal] }
  const legacyMaterial = Object.keys(savedTargets).find((name) => name.trim().toLocaleLowerCase('id-ID') === 'bahan alat')
  const hasLegacyMaterial = expenses.some((item) => item.name.trim().toLocaleLowerCase('id-ID') === 'bahan alat')
  const currentMaterials = expenses.filter((item) => ['bahan', 'alat'].includes(item.name.trim().toLocaleLowerCase('id-ID')))
  const needsMaterialReview = Boolean(legacyMaterial && !hasLegacyMaterial && currentMaterials.length > 1)
  if (legacyMaterial && !hasLegacyMaterial && currentMaterials.length) {
    if (currentMaterials.length === 1 && savedTargets[currentMaterials[0].name] === undefined) savedTargets[currentMaterials[0].name] = savedTargets[legacyMaterial]
    delete savedTargets[legacyMaterial]
  }
  const resolvedTargets = { ...examples[ideal], ...savedTargets }
  const names = Array.from(new Set([...expenses.map((item) => item.name), ...Object.keys(examples[ideal]), ...Object.keys(savedTargets)]))
  const entries = names.map((name) => {
    const raw = resolvedTargets[name] ?? ''
    const unspecified = raw.trim() === ''
    const value = unspecified ? null : Number(raw)
    const valid = value !== null && Number.isFinite(value) && value >= 0 && value <= 100
    const actual = expenses.find((item) => item.name === name)?.amount ?? 0
    return { name, raw, value: valid ? value : null, usingActual: unspecified, amount: valid ? Math.round(base * value / 100) : unspecified ? actual : null }
  })
  const usingActual = entries.filter((item) => item.usingActual)
  const invalidTargets = entries.filter((item) => item.amount === null)
  const complete = base > 0 && entries.length > 0 && entries.every((item) => item.amount !== null)
  const simulatedExpense = complete ? entries.reduce((sum, item) => sum + item.amount!, 0) : null
  const net = simulatedExpense === null ? null : base - simulatedExpense
  const investor = net === null ? null : investorShareFromIncome(base, investorRate)
  const profit = net === null || investor === null ? null : net - investor
  const difference = simulatedExpense === null ? null : actualExpense - simulatedExpense
  const updateTarget = (name: string, value: string) => {
    if (saving || uncertain) return
    const next = { ...targets, [ideal]: { ...targets[ideal], [name]: value } }
    setTargets(next)
    if (storageMode !== 'demo') return
    try { localStorage.setItem(storageKey, JSON.stringify(next)); setSaveError(false) }
    catch { setSaveError(true) }
  }

  const saveSharedTargets = async () => {
    if (!api || !session || saving) return
    try {
      const command = pendingCommand.current ?? api.saveIdealTargets(projectId, targets, sharedVersion)
      pendingCommand.current = command
      setSaving(true)
      setSharedError('')
      const result = await command.submit(session)
      pendingCommand.current = null
      setTargets(result.targets)
      setSharedVersion(result.lock_version)
      setUncertain(false)
      setEditing(false)
      setSaved(true)
      notify('Target tersimpan.', 'success')
    } catch (error) {
      if (error instanceof ProjectDocumentApiError && error.uncertain) {
        setUncertain(true)
        const message = 'Belum pasti tersimpan. Coba simpan lagi.'
        setSharedError(message)
        notify(message, 'warning')
      } else {
        pendingCommand.current = null
        setUncertain(false)
        if (error instanceof ProjectDocumentApiError && error.stale) {
          setEditing(false)
          const message = 'Target baru saja diubah orang lain. Muat ulang dulu sebelum mengubah lagi.'
          setSharedError(message)
          notify(message, 'warning')
        } else {
          const message = error instanceof Error ? error.message : 'Target belum bisa disimpan.'
          setSharedError(message)
          notify(message, 'error')
        }
      }
    } finally { setSaving(false) }
  }
  const canEditShared = Boolean(session?.capabilities.documentWrites && session.csrfToken.length >= 16)

  if (storageMode === 'shared' && sharedLoading) return <section className="project-ideal" aria-label="Simulasi ideal"><h3>Simulasi ideal</h3><p role="status">Memuat target…</p></section>
  if (storageMode === 'shared' && sharedError && !editing) return <section className="project-ideal" aria-label="Simulasi ideal"><h3>Simulasi ideal</h3><p role="alert">{sharedError}</p><button type="button" className="secondary-button" onClick={() => setReloadSequence((current) => current + 1)}>Muat ulang target</button></section>

  return <section className="project-ideal" aria-label="Simulasi ideal">
    <header className="project-ideal-header"><div><h3>Simulasi ideal</h3><p className={view.provisional ? 'project-ideal-provisional' : undefined}>{view.note}</p></div>{(storageMode !== 'shared' || canEditShared) && (storageMode === 'shared' && editing ? <div><button type="button" className="project-ideal-edit" disabled={saving || uncertain} onClick={() => { if (previousTargets.current) setTargets(previousTargets.current); setEditing(false); setSharedError('') }}>Batal</button><button type="button" className="project-ideal-edit" disabled={saving} onClick={() => void saveSharedTargets()}>{saving ? 'Menyimpan…' : uncertain ? 'Coba simpan lagi' : 'Simpan target'}</button></div> : <button type="button" className="project-ideal-edit" onClick={() => { previousTargets.current = targets; setSaved(false); setEditing((current) => !current) }}>{editing ? 'Selesai' : 'Atur target'}</button>)}</header>
    <div className="project-ideal-tabs" role="group" aria-label="Pilihan simulasi ideal">{(['A', 'B', 'C'] as const).map((item) => <button type="button" key={item} aria-pressed={ideal === item} onClick={() => setIdeal(item)}>Ideal {item}</button>)}</div>
    <p className="project-ideal-hint">Angka awal hanya contoh, silakan diubah.</p>
    {storageMode === 'temporary' && <p className="project-ideal-hint">Perubahan target hanya sementara, tidak disimpan.</p>}
    {storageMode === 'shared' && saved && <p role="status" className="project-ideal-hint">Target tersimpan.</p>}
    {storageMode === 'shared' && sharedError && <p role="alert" className="project-ideal-hint">{sharedError}</p>}
    {needsMaterialReview && <p className="project-ideal-hint">Target Bahan Alat sekarang dipisah. Isi target Bahan dan target Alat.</p>}
    {saveError && <p role="alert" className="project-ideal-hint">Target belum tersimpan di browser.</p>}
    {base <= 0 && <p className="project-ideal-hint">Nominal muncul setelah ada Quotation.</p>}
    <table className="project-ideal-table"><thead><tr><th scope="col">Uraian</th><th scope="col">Target</th><th scope="col">Jumlah</th></tr></thead><tbody>
      <tr className="project-ideal-section"><th scope="row" colSpan={2}>{view.row}</th><td>{IDR.format(base)}</td></tr>
      {entries.map((item) => <tr key={item.name}><th scope="row">{item.name}</th><td>{editing ? <label className="project-ideal-input"><input aria-label={`Target ${item.name}`} type="number" inputMode="decimal" min="0" max="100" step="0.1" disabled={saving || uncertain} value={item.raw} onChange={(event) => updateTarget(item.name, event.target.value)} /><span>%</span></label> : item.usingActual ? 'Aktual' : item.value === null ? '—' : percent(item.value)}</td><td>{item.amount === null || base <= 0 ? '—' : IDR.format(item.amount)}</td></tr>)}
      <tr className="project-ideal-total"><th scope="row" colSpan={2}>Total pengeluaran</th><td>{simulatedExpense === null ? '—' : IDR.format(simulatedExpense)}</td></tr>
      <tr><th scope="row" colSpan={2}>Sisa</th><td>{net === null ? '—' : IDR.format(net)}</td></tr>
      <tr><th scope="row" colSpan={2}>Bagian investor{investorRate > 0 ? ` (5% dari ${view.share})` : ''}</th><td>{investor === null ? '—' : investorRate ? `${investor > 0 ? '−' : ''}${IDR.format(investor)}` : 'Tidak berlaku'}</td></tr>
      <tr className="project-ideal-balance"><th scope="row" colSpan={2}>Laba bersih simulasi</th><td>{profit === null ? '—' : IDR.format(profit)}</td></tr>
      <tr><th scope="row" colSpan={2}>Margin laba simulasi</th><td>{profit === null || base <= 0 ? '—' : `${(profit / base * 100).toLocaleString('id-ID', { maximumFractionDigits: 2 })}%`}</td></tr>
    </tbody></table>
    {usingActual.length > 0 && base > 0 && <p className="project-ideal-hint">{usingActual.map((item) => item.name).join(', ')} memakai nominal aktual karena target belum diatur.</p>}
    {invalidTargets.length > 0 && <p role="alert" className="project-ideal-hint">Target {invalidTargets.map((item) => item.name).join(', ')} harus antara 0% dan 100%.</p>}
    {difference !== null && <p className="project-ideal-difference">Selisih dengan pengeluaran asli <strong className={difference > 0 ? 'negative' : 'positive'}>{difference > 0 ? '+' : difference < 0 ? '−' : ''}{IDR.format(Math.abs(difference))}</strong> <span>{difference > 0 ? 'Di atas target' : difference < 0 ? 'Di bawah target' : 'Sesuai target'}</span></p>}
  </section>
}
