import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { TransactionForm } from './FinanceForms'
import { seedFinanceWorkspace } from './financeWorkspace'
import { localProjectTransactionContext } from './localProjectParity'

afterEach(cleanup)

describe('TransactionForm project lock', () => {
  it('counts local project income as a contract payment without another choice', () => {
    const workspace = seedFinanceWorkspace()
    const project = localProjectTransactionContext(workspace.projects.find((item) => item.status === 'active')!)
    const onSave = vi.fn()
    render(<TransactionForm projects={[project]} lockedProjectId={project.id} canonicalProjectContext initialDirection="income" onSave={onSave} onClose={vi.fn()} />)
    expect(screen.queryByRole('checkbox', { name: 'Pembayaran klien untuk Project' })).toBeNull()
    fireEvent.change(screen.getByLabelText('Jumlah *'), { target: { value: '30000000' } })
    fireEvent.change(screen.getByLabelText('Keterangan *'), { target: { value: 'Pembayaran DP' } })
    fireEvent.click(screen.getByRole('button', { name: 'Tambah Transaksi' }))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ contract_payment: { invoice_id: null } }))
  })

  it('prefills and retains the invoice link for a payment shortcut', () => {
    const workspace = seedFinanceWorkspace()
    const project = localProjectTransactionContext(workspace.projects.find((item) => item.status === 'active')!)
    const onSave = vi.fn()
    render(<TransactionForm projects={[project]} lockedProjectId={project.id} canonicalProjectContext initialDirection="income" initialPaymentInvoiceId="invoice-1" onSave={onSave} onClose={vi.fn()} />)
    expect(screen.queryByRole('checkbox', { name: 'Pembayaran klien untuk Project' })).toBeNull()
    fireEvent.change(screen.getByLabelText('Jumlah *'), { target: { value: '30000000' } })
    fireEvent.change(screen.getByLabelText('Keterangan *'), { target: { value: 'Pembayaran invoice' } })
    fireEvent.click(screen.getByRole('button', { name: 'Tambah Transaksi' }))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ contract_payment: { invoice_id: 'invoice-1' } }))
  })
  it('records an instalment with its Tendon number and preserves it when editing', () => {
    const workspace = seedFinanceWorkspace()
    const project = localProjectTransactionContext(workspace.projects.find((item) => item.status === 'active')!)
    const onSave = vi.fn()
    const rendered = render(<TransactionForm projects={[project]} lockedProjectId={project.id} canonicalProjectContext initialDirection="income" onSave={onSave} onClose={vi.fn()} />)
    const category = screen.getByLabelText('Kategori *')
    expect(within(category).getAllByRole('option').map((option) => option.textContent)).toEqual(['DP', 'Tendon', 'Pelunasan'])
    fireEvent.change(category, { target: { value: 'Tendon' } })
    fireEvent.change(screen.getByLabelText('Tendon ke- *'), { target: { value: '3' } })
    fireEvent.change(screen.getByLabelText('Jumlah *'), { target: { value: '30000000' } })
    fireEvent.change(screen.getByLabelText('Keterangan *'), { target: { value: 'Pembayaran' } })
    fireEvent.click(screen.getByRole('button', { name: 'Tambah Transaksi' }))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ category: 'Tendon 3' }))
    rendered.unmount()
    const original = workspace.transactions.find((row) => row.direction === 'income')!
    render(<TransactionForm projects={[project]} lockedProjectId={project.id} canonicalProjectContext transaction={{ ...original, project_id: project.id, category: 'Tendon 3' }} onSave={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByLabelText('Kategori *')).toHaveValue('Tendon')
    expect(screen.getByLabelText('Tendon ke- *')).toHaveValue(3)
  })

  it('shows who bought materials only for local Bahan expenses', () => {
    const workspace = seedFinanceWorkspace()
    const project = localProjectTransactionContext(workspace.projects.find((item) => item.status === 'active')!)
    render(<TransactionForm projects={[project]} lockedProjectId={project.id} canonicalProjectContext onSave={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByLabelText('Dibeli oleh')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Kategori *'), { target: { value: 'Gaji' } })
    expect(screen.queryByLabelText('Dibeli oleh')).toBeNull()
    fireEvent.change(screen.getByLabelText('Kategori *'), { target: { value: 'Bahan' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Pemasukan' }))
    expect(screen.queryByLabelText('Dibeli oleh')).toBeNull()
  })
  it('pins creation to one project and submits immutable context', () => {
    const workspace = seedFinanceWorkspace()
    const project = workspace.projects.find((item) => item.status === 'active')!
    const onSave = vi.fn()
    render(<TransactionForm projects={workspace.projects} lockedProjectId={project.id} onSave={onSave} onClose={vi.fn()} />)
    const dialog = screen.getByRole('dialog')

    expect(within(dialog).getByRole('heading', { name: 'Tambah transaksi' })).toBeTruthy()
    expect(within(dialog).getByText(project.name)).toBeTruthy()
    if (project.client) expect(within(dialog).getByText(new RegExp(`Klien: ${project.client}`))).toBeTruthy()
    expect(within(dialog).queryByRole('group', { name: 'Pilih aktivitas' })).toBeNull()
    expect(within(dialog).queryByLabelText('Project *')).toBeNull()
    expect(within(dialog).queryByLabelText('Perusahaan')).toBeNull()
    expect(within(dialog).queryByLabelText('Dompet')).toBeNull()
    expect(within(dialog).queryByLabelText('Project terkunci')).toBeNull()
    expect(within(dialog).queryByText('Transaksi mengikuti dompet dan unit usaha Project.')).toBeNull()

    fireEvent.change(within(dialog).getByLabelText('Jumlah *'), { target: { value: '1250000' } })
    fireEvent.change(within(dialog).getByLabelText('Keterangan *'), { target: { value: 'Biaya terkunci QA' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tambah Transaksi' }))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ scope: 'project', project_id: project.id, company: project.company, wallet: project.wallet, notes: 'Biaya terkunci QA' }))
  })

  it('keeps editing pinned to the row project', () => {
    const workspace = seedFinanceWorkspace()
    const row = workspace.transactions.find((item) => item.scope === 'project')!
    const project = workspace.projects.find((item) => item.id === row.project_id)!
    const onSave = vi.fn()
    render(<TransactionForm projects={workspace.projects} transaction={row} lockedProjectId={project.id} onSave={onSave} onClose={vi.fn()} />)
    expect(screen.getByRole('heading', { name: 'Ubah transaksi' })).toBeTruthy()
    expect(screen.getByText(project.name)).toBeTruthy()
    expect(screen.queryByLabelText('Project *')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Simpan perubahan' }))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ scope: 'project', project_id: project.id }))
  })

  it('offers the requested local expense categories and retains project bookkeeping context', () => {
    const workspace = seedFinanceWorkspace()
    const project = localProjectTransactionContext(workspace.projects.find((item) => item.status === 'active')!)
    const onSave = vi.fn()
    render(<TransactionForm projects={[project]} lockedProjectId={project.id} canonicalProjectContext onSave={onSave} onClose={vi.fn()} />)

    const category = screen.getByLabelText('Kategori *')
    expect(within(category).getAllByRole('option').map((option) => option.textContent)).toEqual(['Bahan', 'Gaji', 'Konsumsi', 'Bonus', 'Akomodasi', 'Alat', 'Administrasi dan Pengiriman'])
    fireEvent.change(category, { target: { value: 'Akomodasi' } })
    fireEvent.change(screen.getByLabelText('Jumlah *'), { target: { value: '500000' } })
    fireEvent.change(screen.getByLabelText('Keterangan *'), { target: { value: 'Penginapan tim' } })
    fireEvent.click(screen.getByRole('button', { name: 'Tambah Transaksi' }))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ category: 'Akomodasi', project_id: project.id, wallet: project.write_mapping!.wallet, company: project.write_mapping!.company }))
  })

  it('switches direction and categories with the transaction selector', () => {
    const workspace = seedFinanceWorkspace()
    const project = localProjectTransactionContext(workspace.projects.find((item) => item.status === 'active')!)
    const onSave = vi.fn()
    render(<TransactionForm projects={[project]} lockedProjectId={project.id} canonicalProjectContext onSave={onSave} onClose={vi.fn()} />)
    expect(screen.getByRole('radio', { name: 'Pengeluaran' })).toBeChecked()
    fireEvent.click(screen.getByRole('radio', { name: 'Pemasukan' }))
    expect(screen.getByRole('radio', { name: 'Pemasukan' })).toBeChecked()
    expect(screen.getByLabelText('Kategori *')).toHaveValue('DP')
    fireEvent.change(screen.getByLabelText('Jumlah *'), { target: { value: '500000' } })
    fireEvent.change(screen.getByLabelText('Keterangan *'), { target: { value: 'Termin klien' } })
    fireEvent.click(screen.getByRole('button', { name: 'Tambah Transaksi' }))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ direction: 'income', category: 'DP', project_id: project.id }))
  })

  it.each(['Bahan Alat', 'Kategori lama', null])('preserves existing category %s while editing a local transaction', (category) => {
    const workspace = seedFinanceWorkspace()
    const source = workspace.transactions.find((item) => item.scope === 'project' && item.direction === 'expense')!
    const project = localProjectTransactionContext(workspace.projects.find((item) => item.id === source.project_id)!)
    const onSave = vi.fn()
    render(<TransactionForm projects={[project]} transaction={{ ...source, category }} lockedProjectId={project.id} canonicalProjectContext onSave={onSave} onClose={vi.fn()} />)
    expect(screen.getByLabelText('Kategori *')).toHaveValue(category ?? '')
    fireEvent.click(screen.getByRole('button', { name: 'Simpan perubahan' }))
    expect(onSave).toHaveBeenCalled()
    const saved = onSave.mock.calls[0][0]
    if (category) expect(saved.category).toBe(category)
    else expect(saved).not.toHaveProperty('category')
  })

  it('submits the selected wallet for office spending', () => {
    const workspace = seedFinanceWorkspace()
    const onSave = vi.fn()
    render(<TransactionForm projects={workspace.projects} initialScope="office" onSave={onSave} onClose={vi.fn()} />)

    expect(screen.queryByRole('group', { name: 'Pilih aktivitas' })).toBeNull()
    fireEvent.change(screen.getByLabelText('Dompet *'), { target: { value: 'TX Bali' } })
    fireEvent.change(screen.getByLabelText('Jumlah *'), { target: { value: '500000' } })
    fireEvent.change(screen.getByLabelText('Keterangan *'), { target: { value: 'Biaya kantor Bali' } })
    fireEvent.click(screen.getByRole('button', { name: 'Tambah Transaksi' }))

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ scope: 'office', wallet: 'TX Bali', company: null, project_id: null }))
  })

  it('fails closed when a live project has no authoritative wallet and unit mapping', () => {
    const workspace = seedFinanceWorkspace()
    const projects = workspace.projects.map(({ write_mapping: _mapping, ...project }) => project)
    const onSave = vi.fn()
    render(<TransactionForm projects={projects} initialScope="project" liveWrite currentDate="2026-11-10" onSave={onSave} onClose={vi.fn()} />)

    expect(screen.queryByRole('group', { name: 'Pilih aktivitas' })).toBeNull()
    expect(screen.queryByText(/Belum ada Project aktif/)).toBeNull()

    expect(screen.queryByLabelText('Dompet Project')).toBeNull()
    expect(screen.queryByLabelText('Unit usaha Project')).toBeNull()
    fireEvent.change(screen.getByLabelText('Jumlah *'), { target: { value: '500000' } })
    fireEvent.change(screen.getByLabelText('Keterangan *'), { target: { value: 'Bahan Project pertama' } })
    fireEvent.click(screen.getByRole('button', { name: 'Tambah Transaksi' }))

    expect(screen.getByText('Pencatatan belum tersedia untuk pilihan ini.')).toBeTruthy()
    expect(onSave).not.toHaveBeenCalled()
  })

  it('pins a live project transaction to its authoritative wallet and unit', () => {
    const workspace = seedFinanceWorkspace()
    const project = workspace.projects.find((item) => item.status === 'active')!
    const mapped = { ...project, write_mapping: { wallet: 'TX SBY(216)', company: 'TEXTURIN-Surabaya', project: project.id } }
    const onSave = vi.fn()
    render(<TransactionForm projects={[mapped]} lockedProjectId={mapped.id} liveWrite currentDate="2026-11-10" onSave={onSave} onClose={vi.fn()} />)

    expect(screen.queryByLabelText('Dompet Project')).toBeNull()
    expect(screen.queryByLabelText('Unit usaha Project')).toBeNull()
    expect(screen.queryByText('TX SBY', { selector: 'option' })).toBeNull()
    expect(within(screen.getByLabelText('Kategori *')).getAllByRole('option').map((option) => option.textContent)).toEqual(['Bahan', 'Gaji', 'Konsumsi', 'Bonus', 'Akomodasi', 'Alat', 'Administrasi dan Pengiriman'])
    fireEvent.change(screen.getByLabelText('Dibeli oleh'), { target: { value: 'Naufal' } })
    fireEvent.change(screen.getByLabelText('Jumlah *'), { target: { value: '500000' } })
    fireEvent.change(screen.getByLabelText('Keterangan *'), { target: { value: 'Bahan Project pertama' } })
    fireEvent.click(screen.getByRole('button', { name: 'Tambah Transaksi' }))

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ wallet: 'TX SBY(216)', company: 'TEXTURIN-Surabaya', project_id: mapped.id, category: 'Bahan', purchased_by: 'Naufal' }))
  })

  it('accepts any canonical transaction date without helper text or hidden bounds', () => {
    const workspace = seedFinanceWorkspace()
    const activeProject = workspace.projects.find((item) => item.status === 'active')!
    const project = {
      ...activeProject,
      started_on: '2026-11-01',
      write_mapping: { wallet: 'TX SBY(216)', company: 'TEXTURIN-Surabaya', project: activeProject.id },
    }
    const onSave = vi.fn()
    render(<TransactionForm projects={[project]} lockedProjectId={project.id} liveWrite currentDate="2026-11-10" onSave={onSave} onClose={vi.fn()} />)

    const dateInput = screen.getByLabelText(/Tanggal/) as HTMLInputElement
    expect(dateInput).not.toHaveAttribute('min')
    expect(dateInput).not.toHaveAttribute('max')
    expect(screen.queryByText(/Tanggal berlaku mengikuti waktu Asia\/Jakarta/)).toBeNull()
    fireEvent.change(dateInput, { target: { value: '2030-11-04' } })
    fireEvent.change(screen.getByLabelText('Jumlah *'), { target: { value: '1250000' } })
    fireEvent.change(screen.getByLabelText('Keterangan *'), { target: { value: 'Biaya tanggal pilihan admin' } })
    expect(screen.getByLabelText('Jumlah *')).toHaveValue('Rp 1.250.000')
    fireEvent.click(screen.getByRole('button', { name: 'Tambah Transaksi' }))

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ date: '2030-11-04', amount: 1_250_000 }))
  })

  it('selects the first active project when production projects arrive after the modal opens', () => {
    const workspace = seedFinanceWorkspace()
    const projects = workspace.projects.filter((project) => project.status === 'active')
    const onSave = vi.fn()
    const view = render(
      <TransactionForm projects={[]} initialScope="project" liveWrite currentDate="2026-11-10" onSave={onSave} onClose={vi.fn()} />,
    )
    expect(screen.getByText('Belum ada Project aktif. Buat atau aktifkan Project sebelum mencatat transaksi Project.')).toBeTruthy()

    view.rerender(
      <TransactionForm projects={projects} initialScope="project" liveWrite currentDate="2026-11-10" onSave={onSave} onClose={vi.fn()} />,
    )

    expect((screen.getByLabelText('Project *') as HTMLSelectElement).value).toBe(projects[0].id)
  })

  it('rejects a missing locked project visibly', () => {
    const workspace = seedFinanceWorkspace()
    const onSave = vi.fn()
    render(<TransactionForm projects={workspace.projects} lockedProjectId="missing" onSave={onSave} onClose={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Jumlah *'), { target: { value: '1' } })
    fireEvent.change(screen.getByLabelText('Keterangan *'), { target: { value: 'Tidak boleh' } })
    fireEvent.click(screen.getByRole('button', { name: 'Tambah Transaksi' }))
    expect(screen.getByRole('alert').textContent).toContain('Project terkunci tidak tersedia')
    expect(onSave).not.toHaveBeenCalled()
  })
})
