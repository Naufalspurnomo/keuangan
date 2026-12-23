import { ImagePlus, X } from 'lucide-react'
import { useState } from 'react'

import { compressProjectImage } from './projectDocumentImage'

export default function ProjectImageField({ value, disabled, onChange, onError }: {
  value: string | null
  disabled: boolean
  onChange: (value: string | null) => void
  onError: (message: string) => void
}) {
  const [busy, setBusy] = useState(false)
  if (value) return <div className="qi-image"><img src={value} alt="Gambar Project" /><button type="button" className="qi-icon" aria-label="Hapus gambar" title="Hapus gambar" disabled={disabled} onClick={() => onChange(null)}><X size={16} /></button></div>
  return <label className="qi-image is-empty"><ImagePlus size={20} aria-hidden="true" /><span>{busy ? 'Memproses…' : 'Gambar (opsional)'}</span><input aria-label="Gambar Project" type="file" accept="image/png,image/jpeg" disabled={disabled || busy} onChange={async (event) => {
    const input = event.currentTarget
    const file = input.files?.[0]
    if (!file) return
    setBusy(true)
    try { onChange(await compressProjectImage(file)) }
    catch (reason) { onError(reason instanceof Error ? reason.message : 'Gambar belum bisa diproses.') }
    finally { setBusy(false); input.value = '' }
  }} /></label>
}
