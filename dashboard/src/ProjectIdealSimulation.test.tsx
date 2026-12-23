import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ProjectIdealSimulation from './ProjectIdealSimulation'
import { ProjectDocumentApiError, type ProjectDocumentApi, type ProjectDocumentSession } from './projectDocumentApi'

afterEach(() => { cleanup(); localStorage.clear() })

const data = { projectId: 'project-ideal-test', income: 171_250_000, actualExpense: 128_500_000, investorRate: 0.05, expenses: [
  { name: 'Bahan Alat', amount: 74_250_000 },
  { name: 'Akomodasi', amount: 44_500_000 },
  { name: 'Gaji', amount: 9_750_000 },
] }

describe('Project ideal comparison', () => {
  it('loads and saves shared targets with the last version', async () => {
    const targets = { A: {}, B: { Gaji: '12' }, C: {} }
    const session = { csrfToken: 'csrf-token-with-16-chars', capabilities: { documentWrites: true } } as ProjectDocumentSession
    const submit = vi.fn(async () => ({ project_id: data.projectId, targets: { ...targets, B: { Gaji: '15' } }, lock_version: 2 }))
    const api = { getIdealTargets: vi.fn(async () => ({ project_id: data.projectId, targets, lock_version: 1 })), saveIdealTargets: vi.fn(() => ({ submit })) } as unknown as ProjectDocumentApi
    render(<ProjectIdealSimulation {...data} storageMode="shared" api={api} session={session} />)
    expect(await screen.findByRole('row', { name: /Gaji/ })).toHaveTextContent('12%')
    fireEvent.click(screen.getByRole('button', { name: 'Atur target' }))
    fireEvent.change(screen.getByLabelText('Target Gaji'), { target: { value: '15' } })
    fireEvent.click(screen.getByRole('button', { name: 'Simpan target' }))
    expect(await screen.findByText('Target tersimpan.')).toBeVisible()
    expect(api.saveIdealTargets).toHaveBeenCalledWith(data.projectId, { ...targets, B: { Gaji: '15' } }, 1)
    expect(submit).toHaveBeenCalledWith(session)
    expect(localStorage.getItem('hollawall-demo-ideal-project-ideal-test')).toBeNull()
  })

  it('retries an uncertain save using the same command and prevents conflicting edits', async () => {
    const targets = { A: {}, B: { Gaji: '12' }, C: {} }
    const session = { csrfToken: 'csrf-token-with-16-chars', capabilities: { documentWrites: true } } as ProjectDocumentSession
    const submit = vi.fn().mockRejectedValueOnce(new ProjectDocumentApiError('Koneksi terputus', { code: 'outcome_unknown', uncertain: true, retryable: true })).mockResolvedValueOnce({ project_id: data.projectId, targets, lock_version: 2 })
    const api = { getIdealTargets: vi.fn(async () => ({ project_id: data.projectId, targets, lock_version: 1 })), saveIdealTargets: vi.fn(() => ({ submit })) } as unknown as ProjectDocumentApi
    render(<ProjectIdealSimulation {...data} storageMode="shared" api={api} session={session} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Atur target' }))
    fireEvent.click(screen.getByRole('button', { name: 'Simpan target' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/belum pasti/i)
    expect(screen.getByLabelText('Target Gaji')).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Coba simpan lagi' }))
    expect(await screen.findByText('Target tersimpan.')).toBeVisible()
    expect(api.saveIdealTargets).toHaveBeenCalledTimes(1)
    expect(submit).toHaveBeenCalledTimes(2)
  })

  it('requires a reload when another administrator changed the targets', async () => {
    const targets = { A: {}, B: { Gaji: '12' }, C: {} }
    const latest = { A: {}, B: { Gaji: '18' }, C: {} }
    const session = { csrfToken: 'csrf-token-with-16-chars', capabilities: { documentWrites: true } } as ProjectDocumentSession
    const submit = vi.fn().mockRejectedValue(new ProjectDocumentApiError('conflict', { code: 'optimistic_lock_conflict', stale: true }))
    const api = { getIdealTargets: vi.fn().mockResolvedValueOnce({ project_id: data.projectId, targets, lock_version: 1 }).mockResolvedValueOnce({ project_id: data.projectId, targets: latest, lock_version: 2 }), saveIdealTargets: vi.fn(() => ({ submit })) } as unknown as ProjectDocumentApi
    render(<ProjectIdealSimulation {...data} storageMode="shared" api={api} session={session} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Atur target' }))
    fireEvent.click(screen.getByRole('button', { name: 'Simpan target' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('diubah orang lain')
    expect(screen.queryByLabelText('Target Gaji')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Muat ulang target' }))
    expect(await screen.findByRole('row', { name: /Gaji/ })).toHaveTextContent('18%')
  })
  it('keeps temporary production scenarios separate from demo targets', () => {
    localStorage.setItem('hollawall-demo-ideal-project-ideal-test', JSON.stringify({ A: {}, B: { Gaji: '99' }, C: {} }))
    render(<ProjectIdealSimulation {...data} storageMode="temporary" />)
    expect(within(screen.getByRole('table')).getByRole('row', { name: /Gaji/ })).toHaveTextContent('10%')
    fireEvent.click(screen.getByRole('button', { name: 'Atur target' }))
    fireEvent.change(screen.getByLabelText('Target Gaji'), { target: { value: '12' } })
    expect(localStorage.getItem('hollawall-demo-ideal-project-ideal-test')).toContain('99')
    expect(screen.getByText(/hanya sementara/i)).toBeVisible()
  })
  it('falls back to cash income, clearly marked, when there is no quotation', () => {
    render(<ProjectIdealSimulation {...data} />)
    const table = within(screen.getByRole('table'))
    expect(table.getByRole('row', { name: /Total pengeluaran/ })).toHaveTextContent('Rp 111.312.500')
    expect(table.getByRole('row', { name: /^Sisa/ })).toHaveTextContent('Rp 59.937.500')
    expect(table.getByRole('row', { name: /Bagian investor/ })).toHaveTextContent('Rp 8.562.500')
    expect(table.getByRole('row', { name: /Laba bersih simulasi/ })).toHaveTextContent('Rp 51.375.000')
    expect(table.getByRole('row', { name: /Margin laba simulasi/ })).toHaveTextContent('30%')
    expect(screen.getByText(/Selisih dengan pengeluaran asli/)).toHaveTextContent('Rp 17.187.500')
    expect(screen.getByText(/Angka awal hanya contoh/)).toBeVisible()
    expect(screen.getByText('Belum ada Quotation, sementara pakai kas masuk')).toBeVisible()
    expect(table.getByRole('row', { name: /Kas masuk/ })).toHaveTextContent('Rp 171.250.000')
  })

  it.each([
    [{ source: 'sales_order', version: null, number: 'SO-001' }, 'Dari Sales Order SO-001', 'Nilai kontrak'],
    [{ source: 'quotation_accepted', version: 2, number: null }, 'Dari Quotation v2, sudah deal', 'Nilai kontrak'],
    [{ source: 'quotation_sent', version: 3, number: null }, 'Dari Quotation v3, belum deal', 'Nilai Quotation'],
    [{ source: 'quotation_draft', version: 1, number: null }, 'Dari Quotation v1, masih draf', 'Nilai Quotation'],
  ] as const)('starts from the deal value rather than the cash received (%o)', async (source, note, label) => {
    const api = { getIdealTargets: vi.fn(async () => ({ project_id: data.projectId, targets: { A: {}, B: {}, C: {} }, lock_version: 0, basis: { ...source, amount: 100_000_000 } })) } as unknown as ProjectDocumentApi
    render(<ProjectIdealSimulation {...data} income={30_000_000} storageMode="shared" api={api} />)
    expect(await screen.findByText(note)).toBeVisible()
    const table = within(screen.getByRole('table'))
    expect(table.getByRole('row', { name: new RegExp(label === 'Nilai kontrak' ? '^Nilai kontrak' : '^Nilai Quotation') })).toHaveTextContent('Rp 100.000.000')
    expect(table.getByRole('row', { name: /Total pengeluaran/ })).toHaveTextContent('Rp 65.000.000')
    expect(table.getByRole('row', { name: /^Sisa/ })).toHaveTextContent('Rp 35.000.000')
    expect(table.getByRole('row', { name: /Bagian investor/ })).toHaveTextContent('Rp 5.000.000')
    expect(table.getByRole('row', { name: /Laba bersih simulasi/ })).toHaveTextContent('Rp 30.000.000')
  })

  it('provides three example levels while keeping a previously saved target', () => {
    localStorage.setItem('hollawall-demo-ideal-project-ideal-test', JSON.stringify({ A: {}, B: { Gaji: '12' }, C: {} }))
    render(<ProjectIdealSimulation {...data} />)
    const table = within(screen.getByRole('table'))
    expect(table.getByRole('row', { name: /Gaji/ })).toHaveTextContent('12%')
    fireEvent.click(screen.getByRole('button', { name: 'Ideal A' }))
    expect(table.getByRole('row', { name: /Total pengeluaran/ })).toHaveTextContent('Rp 85.625.000')
    fireEvent.click(screen.getByRole('button', { name: 'Ideal C' }))
    expect(table.getByRole('row', { name: /Total pengeluaran/ })).toHaveTextContent('Rp 135.287.500')
    fireEvent.click(screen.getByRole('button', { name: 'Ideal B' }))
    expect(table.getByRole('row', { name: /Gaji/ })).toHaveTextContent('12%')
  })

  it('keeps the example C budget within income when all standard expense categories occur', () => {
    const expenses = [...data.expenses, ...['Konsumsi', 'Bonus', 'Alat', 'Biaya admin pemasukan'].map((name) => ({ name, amount: 1 }))]
    render(<ProjectIdealSimulation {...data} income={1000} expenses={expenses} />)
    fireEvent.click(screen.getByRole('button', { name: 'Ideal C' }))
    expect(within(screen.getByRole('table')).getByRole('row', { name: /Total pengeluaran/ })).toHaveTextContent('Rp 1.000')
  })

  it('keeps an existing material target without counting the old category twice', () => {
    localStorage.setItem('hollawall-demo-ideal-project-ideal-test', JSON.stringify({ A: {}, B: { 'Bahan Alat': '42' }, C: {} }))
    const view = render(<ProjectIdealSimulation {...data} expenses={[{ name: 'Bahan', amount: 100 }, data.expenses[1], data.expenses[2]]} />)
    expect(within(screen.getByRole('table')).getByRole('row', { name: /Bahan/ })).toHaveTextContent('42%')
    expect(screen.queryByRole('row', { name: /Bahan Alat/ })).toBeNull()
    view.unmount()
    render(<ProjectIdealSimulation {...data} expenses={[{ name: 'Bahan', amount: 100 }, { name: 'Alat', amount: 50 }, data.expenses[1], data.expenses[2]]} />)
    expect(screen.getByText(/Target Bahan Alat sekarang dipisah/)).toBeVisible()
    expect(screen.queryByRole('row', { name: /Bahan Alat/ })).toBeNull()
  })

  it('includes actual spending for a category without a target, then saves a configured target', () => {
    const view = render(<ProjectIdealSimulation {...data} expenses={[...data.expenses, { name: 'Biaya khusus', amount: 1000 }]} />)
    expect(screen.getByText(/Biaya khusus memakai nominal aktual/)).toBeVisible()
    expect(within(screen.getByRole('table')).getByRole('row', { name: /Biaya khusus/ })).toHaveTextContent('Aktual')
    expect(within(screen.getByRole('table')).getByRole('row', { name: /Total pengeluaran/ })).toHaveTextContent('Rp 111.313.500')
    fireEvent.click(screen.getByRole('button', { name: 'Ideal A' }))
    fireEvent.click(screen.getByRole('button', { name: 'Atur target' }))
    for (const [name, value] of [['Bahan Alat', '30'], ['Akomodasi', '20'], ['Gaji', '10'], ['Biaya khusus', '1']]) {
      fireEvent.change(screen.getByLabelText(`Target ${name}`), { target: { value } })
    }
    expect(within(screen.getByRole('table')).getByRole('row', { name: /Total pengeluaran/ })).toHaveTextContent('Rp 104.462.500')
    view.unmount()
    render(<ProjectIdealSimulation {...data} expenses={[...data.expenses, { name: 'Biaya khusus', amount: 1000 }]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Ideal A' }))
    expect(within(screen.getByRole('table')).getByRole('row', { name: /Total pengeluaran/ })).toHaveTextContent('Rp 104.462.500')
  })

  it('does not present an invalid percentage or a zero-income scenario as a completed simulation', () => {
    const view = render(<ProjectIdealSimulation {...data} />)
    fireEvent.click(screen.getByRole('button', { name: 'Atur target' }))
    fireEvent.change(screen.getByLabelText('Target Gaji'), { target: { value: '101' } })
    expect(screen.getByRole('alert')).toHaveTextContent('Target Gaji harus antara 0% dan 100%')
    expect(within(screen.getByRole('table')).getByRole('row', { name: /Total pengeluaran/ })).toHaveTextContent('—')
    view.unmount()
    render(<ProjectIdealSimulation {...data} projectId="no-income" income={0} />)
    expect(screen.getByText(/Nominal muncul setelah ada Quotation/)).toBeVisible()
  })
})
