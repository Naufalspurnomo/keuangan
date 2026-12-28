import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import ProjectDocumentComposer from './ProjectDocumentComposer'
import { newCommercialLine } from './commercialLines'
import { createEmptyDocumentDraft, createEmptyProjectDraft, type ProjectRecord } from './projectDocuments'

const project: ProjectRecord = {
  ...createEmptyProjectDraft('2026-11-03'),
  id: '018f9ca2-355a-4d66-b1d5-4d4be6e2f321',
  name: 'Lobby Marvell',
  client_name: 'PT Marvell',
  issuer_key: 'cv-holla-berkreasi',
  status: 'active',
  wallet: 'CV HB(101)',
  company: 'HOLLA',
  lock_version: 1,
  archived_at: null,
  created_at: '2026-11-03T10:00:00Z',
  updated_at: '2026-11-03T10:00:00Z',
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const areaInvoice = () => {
  const document = createEmptyDocumentDraft(project.id, 'invoice', '2026-11-03')
  document.lines[0] = { ...newCommercialLine('hollawall'), id: 'line-1' }
  return document
}
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const invoiceSummary = { invoice_kind: 'DP' as const, due_date: null, invoice_total: 80, paid_total: 0, outstanding: 80, payment_status: 'UNPAID' as const }

function setup(over: Partial<ComponentProps<typeof ProjectDocumentComposer>> = {}) {
  const onSave = vi.fn()
  const onClose = vi.fn()
  const props = { project, document: createEmptyDocumentDraft(project.id, 'invoice', '2026-11-03'), writesEnabled: true, ...over }
  return { ...props, onSave, onClose, ...render(<ProjectDocumentComposer {...props} onSave={onSave} onClose={onClose} />) }
}

describe('ProjectDocumentComposer', () => {
  it('updates the total and the sheet while typing', () => {
    setup({ document: areaInvoice() })
    fill('Deskripsi item 1', 'Panel akustik')
    fill('Jumlah item 1', '2.5')
    fill('Harga item 1', '100000')
    fill('Pajak %', '11')
    expect(screen.getByLabelText('Harga item 1')).toHaveValue('Rp 100.000')
    expect(screen.getByRole('article')).toHaveTextContent('Rp 277.500')
    expect(screen.getByText('Total', { selector: '.qi-editor-total span' }).parentElement).toHaveTextContent('Rp 277.500')
  })

  it('saves a billed area without inventing dimensions, and issues only when asked', () => {
    const { onSave } = setup({ document: areaInvoice() })
    fill('Deskripsi item 1', 'Wall')
    fill('Jumlah item 1', '2.5')
    fill('Harga item 1', '100000')
    click('Simpan draf')
    expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ lines: [expect.objectContaining({ billed_area_m2: '2.5', quantity: '2.5', line_total: 250_000 })] }), false)
    click('Terbitkan')
    expect(onSave).toHaveBeenLastCalledWith(expect.anything(), true)
  })

  it('replaces old dimensions when the area is typed directly', () => {
    const document = createEmptyDocumentDraft(project.id, 'invoice', '2026-11-03')
    document.lines[0] = { ...document.lines[0], description: 'Wall', pricing_mode: 'area_rate', unit: 'm²', width: '3', height: '2', quantity: '6', billed_area_m2: '6', unit_price: 100_000 }
    const { onSave } = setup({ document })
    fill('Jumlah item 1', '5.5')
    click('Simpan draf')
    expect(onSave.mock.calls[0][0].lines[0]).toMatchObject({ quantity: '5.5', billed_area_m2: '5.5', line_total: 550_000 })
    expect(onSave.mock.calls[0][0].lines[0].width ?? null).toBeNull()
  })

  it('adds and removes items, but never the last one', () => {
    setup()
    expect(screen.queryByRole('button', { name: 'Hapus item 1' })).toBeNull()
    click('Tambah item')
    click('Hapus item 2')
    expect(screen.queryByLabelText('Deskripsi item 2')).toBeNull()
  })

  it('suggests what remains on a final invoice and lets the amount change', () => {
    const { onSave } = setup({ residual: 7_500_000 })
    fireEvent.click(screen.getByRole('radio', { name: 'Pelunasan' }))
    expect(screen.getByLabelText('Deskripsi item 1')).toHaveValue('Pelunasan akhir')
    expect(screen.getByRole('article')).toHaveTextContent('Rp 7.500.000')
    fill('Nominal item 1', '7000000')
    click('Terbitkan')
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ invoice_kind: 'FINAL', lines: [expect.objectContaining({ unit_price: 7_000_000 })] }), true)
  })

  it('stops an incomplete document before it is sent', async () => {
    const { onSave } = setup()
    click('Simpan draf')
    expect(await screen.findByRole('alert')).toHaveTextContent('Deskripsi item')
    fill('Deskripsi item 1', 'Wall')
    click('Simpan draf')
    expect(await screen.findByRole('alert')).toHaveTextContent('lebih dari Rp 0')
    expect(onSave).not.toHaveBeenCalled()
  })

  it('cannot save without permission and keeps unsaved work until confirmed', () => {
    const { onClose, rerender, document } = setup()
    fill('Catatan', 'Perubahan lokal')
    click('Tutup')
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    rerender(<ProjectDocumentComposer project={project} document={document} writesEnabled={false} onSave={vi.fn()} onClose={onClose} />)
    expect(screen.getByRole('button', { name: 'Simpan draf' })).toBeDisabled()
  })

  it('offers to record a payment when there is no income to receipt', () => {
    const onRecordPayment = vi.fn()
    setup({ document: createEmptyDocumentDraft(project.id, 'receipt', '2026-11-03'), receiptOptions: { invoices: [], transactions: [] }, onRecordPayment })
    expect(screen.queryByRole('article')).toBeNull()
    click('Catat bayar')
    expect(onRecordPayment).toHaveBeenCalledOnce()
  })

  it('fits the receipt to the chosen invoice', () => {
    const { onSave } = setup({
      document: { ...createEmptyDocumentDraft(project.id, 'receipt', '2026-11-03'), applies_to_invoice_id: 'invoice-a' },
      receiptOptions: {
        invoices: [{ ...invoiceSummary, invoice_id: 'invoice-a', official_number: 'INV-A' }, { ...invoiceSummary, invoice_id: 'invoice-b', official_number: 'INV-B', outstanding: 70 }],
        transactions: [{ transaction_id: 'income-1', source_key: 'income-1', amount: 150, available_amount: 150, description: 'Pembayaran gabungan', transaction_date: '2026-11-03' }],
      },
    })
    fireEvent.click(screen.getByRole('checkbox'))
    expect(screen.getByLabelText('Nominal Pembayaran gabungan')).toHaveValue('Rp 80')
    fireEvent.change(screen.getByRole('combobox', { name: 'Invoice' }), { target: { value: 'invoice-b' } })
    expect(screen.getByLabelText('Nominal Pembayaran gabungan')).toHaveValue('Rp 70')
    click('Terbitkan')
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ applies_to_invoice_id: 'invoice-b', allocations: [expect.objectContaining({ source_key: 'income-1', amount: 70 })] }), true)
  })

  it('locks the income of a saved receipt draft', () => {
    setup({ document: { ...createEmptyDocumentDraft(project.id, 'receipt', '2026-11-03'), id: '55555555-5555-4555-8555-555555555555', allocations: [{ transaction_id: 'income-1', source_key: 'income-1', amount: 100_000, description: 'Transfer DP', transaction_date: '2026-11-03' }] } })
    expect(screen.getByText('Transfer DP')).toBeTruthy()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('accepts only PNG or JPEG and stores the compressed image', async () => {
    const { onSave } = setup()
    fill('Deskripsi item 1', 'Panel')
    fill('Nominal item 1', '1000')
    const pick = (file: File) => fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } })
    pick(new File(['svg'], 'project.svg', { type: 'image/svg+xml' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('PNG atau JPEG')

    const imageDataUrl = 'data:image/jpeg;base64,/9j/2Q=='
    class MockImage {
      naturalWidth = 1
      naturalHeight = 1
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      set src(_value: string) { this.onload?.() }
    }
    vi.stubGlobal('Image', MockImage)
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(imageDataUrl)
    pick(new File(['jpeg'], 'project.jpg', { type: 'image/jpeg' }))
    await waitFor(() => expect(document.querySelector('.paper-image')).toBeTruthy())
    click('Simpan draf')
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ project_image_url: imageDataUrl }), false)
  })
})
