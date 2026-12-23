import { commercialPolicy, type CommercialPolicy } from './commercialDocumentPolicy'
import type { DocumentLineInput } from './projectDocuments'

const UNITS = ['m²', 'unit', 'paket', 'titik', 'meter', 'hari']

export function lineUnits(policy: CommercialPolicy, current: string) {
  const units = policy.pricing_mode === 'fixed_artwork' ? ['artwork', ...UNITS] : UNITS
  return units.includes(current) || !current ? units : [current, ...units]
}

export function lineQuantity(line: DocumentLineInput) {
  return line.display_quantity || line.billed_area_m2 || line.quantity
}

/** Quantity and unit decide how the brand prices a line, so the two always move together. */
export function withQuantity(line: DocumentLineInput, policy: CommercialPolicy, quantity: string, unit = line.unit): DocumentLineInput {
  const base: DocumentLineInput = {
    id: line.id, description: line.description, unit_price: line.unit_price, discount_percent: line.discount_percent, quantity, unit,
  }
  if (unit === 'artwork' && policy.pricing_mode === 'fixed_artwork') {
    return { ...base, discount_percent: '0', pricing_mode: 'fixed_artwork', display_quantity: quantity, original_price: line.original_price ?? null, width: line.width, height: line.height, dimension_unit: line.dimension_unit }
  }
  if (unit === 'm²' && policy.pricing_mode !== 'fixed_artwork') {
    return { ...base, pricing_mode: policy.pricing_mode, billed_area_m2: quantity, area_rounding: 'half_up' }
  }
  return { ...base, pricing_mode: 'legacy_generic' }
}

let sequence = 0

export function newCommercialLine(templateKey: string): DocumentLineInput {
  const policy = commercialPolicy(templateKey)
  sequence += 1
  const empty: DocumentLineInput = { id: `line-${Date.now()}-${sequence}`, description: '', quantity: '', unit: '', unit_price: 0, discount_percent: '0' }
  return policy.pricing_mode === 'fixed_artwork' ? withQuantity(empty, policy, '1', 'artwork') : withQuantity(empty, policy, '', 'm²')
}
