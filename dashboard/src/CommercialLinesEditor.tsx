import { Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'

import RupiahAmountInput from './RupiahAmountInput'
import { commercialPolicy, normalizeCommercialLine } from './commercialDocumentPolicy'
import { lineQuantity, lineUnits, newCommercialLine, withQuantity } from './commercialLines'
import type { DocumentLineInput } from './projectDocuments'

const IDR = new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 })

interface CommercialLinesEditorProps {
  lines: DocumentLineInput[]
  templateKey: string
  disabled: boolean
  /** An invoice instalment is one sum of money, without quantity or unit. */
  amountOnly?: boolean
  onChange: (lines: DocumentLineInput[]) => void
}

export default function CommercialLinesEditor({ lines, templateKey, disabled, amountOnly = false, onChange }: CommercialLinesEditorProps) {
  const policy = commercialPolicy(templateKey)
  const [extra, setExtra] = useState<Set<string>>(() => new Set())
  const replace = (index: number, line: DocumentLineInput) => onChange(lines.map((item, position) => position === index ? line : item))
  const total = (line: DocumentLineInput) => {
    try {
      const clean = normalizeCommercialLine({ ...line, description: line.description || '-' }, policy)
      return Math.round(clean.line_total * (100 - Number(clean.discount_percent || 0)) / 100)
    } catch { return 0 }
  }
  const add = () => onChange([...lines, amountOnly
    ? { ...newCommercialLine(templateKey), quantity: '1', unit: 'termin', pricing_mode: 'legacy_generic', billed_area_m2: undefined, display_quantity: undefined, area_rounding: undefined }
    : newCommercialLine(templateKey)])

  return <div className="qi-lines">
    {lines.map((line, index) => {
      const number = index + 1
      const artwork = line.pricing_mode === 'fixed_artwork'
      const hasExtra = artwork ? line.original_price != null : Number(line.discount_percent) > 0
      return <div className={`qi-line${amountOnly ? ' is-amount' : ''}`} key={line.id} role="group" aria-label={`Item ${number}`}>
        <label className="qi-line-description"><span>Item {number}</span><input aria-label={`Deskripsi item ${number}`} value={line.description} disabled={disabled} onChange={(event) => replace(index, { ...line, description: event.target.value })} /></label>
        {!amountOnly && <>
          <label><span>{line.unit === 'm²' ? 'Luas' : 'Qty'}</span><input aria-label={`Jumlah item ${number}`} inputMode="decimal" value={lineQuantity(line)} disabled={disabled} onChange={(event) => replace(index, withQuantity(line, policy, event.target.value))} /></label>
          <label><span>Satuan</span><select aria-label={`Satuan item ${number}`} value={line.unit} disabled={disabled} onChange={(event) => replace(index, withQuantity(line, policy, lineQuantity(line), event.target.value))}>{lineUnits(policy, line.unit).map((unit) => <option key={unit}>{unit}</option>)}</select></label>
        </>}
        <RupiahAmountInput caption={amountOnly ? 'Nominal' : 'Harga'} label={`${amountOnly ? 'Nominal' : 'Harga'} item ${number}`} value={line.unit_price || null} required={false} disabled={disabled} onChange={(amount) => replace(index, { ...line, unit_price: amount ?? 0 })} />
        {!amountOnly && <output className="qi-line-total" aria-label={`Total item ${number}`}>{IDR.format(total(line))}</output>}
        {lines.length > 1 && <button type="button" className="qi-icon qi-line-remove" aria-label={`Hapus item ${number}`} title="Hapus" disabled={disabled} onClick={() => onChange(lines.filter((item) => item.id !== line.id))}><Trash2 size={16} /></button>}
        {!amountOnly && (hasExtra || extra.has(line.id)
          ? artwork
            ? <RupiahAmountInput caption="Harga awal (dicoret)" label={`Harga awal item ${number}`} value={line.original_price ?? null} required={false} disabled={disabled} onChange={(amount) => replace(index, { ...line, original_price: amount })} />
            : <label><span>Diskon %</span><input aria-label={`Diskon item ${number}`} inputMode="decimal" value={line.discount_percent} disabled={disabled} onChange={(event) => replace(index, { ...line, discount_percent: event.target.value })} /></label>
          : <button type="button" className="qi-text-button qi-line-extra" disabled={disabled} onClick={() => setExtra((current) => new Set(current).add(line.id))}>+ {artwork ? 'Harga awal' : 'Diskon'}</button>)}
      </div>
    })}
    <button type="button" className="qi-text-button" disabled={disabled} onClick={add}><Plus size={16} /> Tambah item</button>
  </div>
}
