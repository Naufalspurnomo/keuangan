import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import ProjectDocumentPreview from './ProjectDocumentPreview'
import { createEmptyDocumentDraft, createEmptyProjectDraft, type ProjectDocumentDraft, type ProjectDocumentRecord, type ProjectRecord } from './projectDocuments'

const baseProject: ProjectRecord = {
  ...createEmptyProjectDraft('2026-11-03'),
  id: '018f9ca2-355a-4d66-b1d5-4d4be6e2f321',
  name: 'Feature Wall',
  client_name: 'PT Marvell',
  issuer_key: 'hollawall',
  wallet: 'CV HB(101)',
  company: 'HOLLA',
  status: 'active',
  lock_version: 1,
  archived_at: null,
  created_at: '2026-11-03T10:00:00Z',
  updated_at: '2026-11-03T10:00:00Z',
}

function documentFor(project: ProjectRecord, template: 'hollawall' | 'hojja' | 'texturin' | 'texturin-surabaya' | 'texturin-bali', line: ProjectDocumentDraft['lines'][number]) {
  return {
    ...createEmptyDocumentDraft(project.id, 'invoice', '2026-11-03'),
    template_key: template,
    template_version: 'commercial-v3',
    payment_profile_key: project.issuer_key,
    lines: [line],
  }
}

afterEach(cleanup)

const line = (over: Partial<ProjectDocumentDraft['lines'][number]> = {}): ProjectDocumentDraft['lines'][number] => ({
  id: 'line-1', description: 'Pekerjaan', quantity: '1', unit: 'unit', unit_price: 100_000, discount_percent: '0', pricing_mode: 'legacy_generic', ...over,
})
const page = () => screen.getByRole('article')

describe('ProjectDocumentPreview', () => {
  it('shows a DP invoice as one amount without asking for a second deposit', () => {
    const document = documentFor(baseProject, 'hollawall', line({ description: 'Uang muka', unit: 'termin', unit_price: 2_500_000 }))
    document.invoice_kind = 'DP'
    document.due_date = '2026-11-10'
    render(<ProjectDocumentPreview project={baseProject} document={document} />)
    expect(page()).toHaveAttribute('data-page-size', 'A5')
    expect(page()).toHaveTextContent('Rp 2.500.000')
    expect(page()).toHaveTextContent('Jatuh tempo :November 10 2026')
    expect(page()).not.toHaveTextContent('Down Payment')
    expect(within(page()).queryByRole('columnheader', { name: 'Qty' })).toBeNull()
  })

  it.each(['hollawall', 'hojja', 'texturin-surabaya', 'texturin-bali'] as const)('shows every item, the notes and the project image for %s', (brand) => {
    const document = documentFor(baseProject, brand, line())
    document.type = 'sales_order'
    document.notes = 'Catatan khusus pelanggan'
    document.project_image_url = 'data:image/png;base64,aW1hZ2U='
    document.lines = Array.from({ length: 6 }, (_, index) => line({ id: `line-${index}`, description: `Pekerjaan ${index + 1}` }))
    render(<ProjectDocumentPreview project={baseProject} document={document} />)
    expect(page()).toHaveAttribute('data-template', brand)
    for (let index = 1; index <= 6; index += 1) expect(page()).toHaveTextContent(`Pekerjaan ${index}`)
    expect(page()).toHaveTextContent('Catatan khusus pelanggan')
    expect(within(page()).getByAltText('Project Feature Wall')).toBeTruthy()
  })

  it('prices Hollawall work by area with a 30% down payment', () => {
    const document = documentFor(baseProject, 'hollawall', line({ quantity: '', unit: 'm²', unit_price: 200_000, pricing_mode: 'area_rate', width: '3', height: '2', dimension_unit: 'm', area_rounding: 'exact' }))
    document.type = 'sales_order'
    render(<ProjectDocumentPreview project={baseProject} document={document} title="Quotation" />)
    for (const text of ['Quotation', 'HARGA/M²', '6 m²', 'Rp 1.200.000', 'Down Payment 30%', 'Rp 360.000']) expect(page()).toHaveTextContent(text)
  })

  it('shows the original and the agreed price of a Hojja artwork with 50% DP', () => {
    const document = documentFor(baseProject, 'hojja', line({ unit: 'artwork', unit_price: 3_100_000, pricing_mode: 'fixed_artwork', display_quantity: '1', width: '2.2', height: '1.4', dimension_unit: 'm', original_price: 3_500_000 }))
    document.type = 'sales_order'
    render(<ProjectDocumentPreview project={{ ...baseProject, company: 'HOJJA' }} document={document} title="Quotation" />)
    expect(page()).toHaveAttribute('data-page-size', 'A4')
    expect(page().querySelector('del')).toHaveTextContent('Rp 3.500.000')
    for (const text of ['(2,2 x 1,4 m)', 'Rp 3.100.000', 'Down Payment 50%', 'Rp 1.550.000']) expect(page()).toHaveTextContent(text)
  })

  it('uses the agreed deposit in the amount and in the Texturin terms', () => {
    const document = documentFor(baseProject, 'texturin-surabaya', line({ quantity: '13.47', billed_area_m2: '13.47', unit: 'm²', unit_price: 250_000, pricing_mode: 'ppm_area' }))
    Object.assign(document, { type: 'sales_order', deposit_percent: 45 })
    render(<ProjectDocumentPreview project={baseProject} document={document} title="Quotation" />)
    for (const text of ['13,47 m²', 'Rp 3.367.500', '45%', 'signature fee sebesar 45%']) expect(page()).toHaveTextContent(text)
    expect(page()).not.toHaveTextContent('sebesar 30%')
  })

  it('keeps Texturin Surabaya terms off a Bali invoice and shows its tax', () => {
    const document = documentFor(baseProject, 'texturin-bali', line({ quantity: '6', billed_area_m2: '6', unit: 'm²', unit_price: 200_000, pricing_mode: 'ppm_area' }))
    document.tax_percent = '11'
    render(<ProjectDocumentPreview project={baseProject} document={document} />)
    expect(page()).toHaveTextContent('Pajak 11%Rp 132.000')
    expect(page()).toHaveTextContent('TotalRp 1.332.000')
    expect(page()).not.toHaveTextContent('signature fee')
  })

  it('lists the agreed work on a DP invoice', () => {
    const order = { ...documentFor(baseProject, 'hollawall', line()), id: 'order', status: 'issued', number: 'SO/HW/2026/000001' } as unknown as ProjectDocumentRecord
    order.totals = { lines: [{ ...line({ description: 'Mural kiri', quantity: '10', unit: 'm²', unit_price: 1_000_000, pricing_mode: 'area_rate' }), gross: 10_000_000, discount: 0, total: 10_000_000 }], subtotal: 10_000_000, document_discount: 0, taxable_base: 10_000_000, tax: 0, total: 10_000_000 }
    const document = documentFor(baseProject, 'hollawall', line({ description: 'DP 30% — Mural', unit: 'termin', unit_price: 3_000_000 }))
    render(<ProjectDocumentPreview project={baseProject} document={document} agreement={{ order, depositPercent: 30, validDays: 14 }} />)
    for (const text of ['Mural kiri', '10 m²', 'TOTALRp 10.000.000', 'Down Payment 30%Rp 3.000.000', 'is 14 days since']) expect(page()).toHaveTextContent(text)
  })

  it('keeps an unfinished draft visible instead of failing', () => {
    render(<ProjectDocumentPreview project={baseProject} document={documentFor(baseProject, 'hollawall', line({ description: '', unit_price: 0 }))} />)
    expect(page()).toHaveTextContent('DRAF')
  })

  it('renders a receipt as an acknowledgement of the money received', () => {
    const document = createEmptyDocumentDraft(baseProject.id, 'receipt', '2026-11-03')
    document.allocations = [{ transaction_id: 'a', source_key: 'a', amount: 200_000, transaction_date: '2026-11-02' }]
    render(<ProjectDocumentPreview project={baseProject} document={document} invoiceNumber="INV/HW/2026/000001" />)
    for (const text of ['Kuitansi', 'Rp 200.000', 'Dua ratus ribu rupiah', 'Diterima dariPT Marvell', 'Invoice INV/HW/2026/000001', 'November 2 2026']) expect(page()).toHaveTextContent(text)
    expect(within(page()).queryByRole('table')).toBeNull()
  })
})
