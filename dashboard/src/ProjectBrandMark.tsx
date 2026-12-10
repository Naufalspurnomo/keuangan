import hollawallLogo from './assets/hollawall-logo.png'
import hojjaLogo from './assets/hojja-logo.png'
import texturinLogo from './assets/texturin-logo.png'

const BRAND_LOGOS: Record<string, { key: 'holla' | 'hojja' | 'texturin'; label: string; src: string }> = {
  Holla: { key: 'holla', label: 'Holla', src: hollawallLogo },
  Hojja: { key: 'hojja', label: 'Hojja', src: hojjaLogo },
  'Texturin Surabaya': { key: 'texturin', label: 'Texturin', src: texturinLogo },
  'Texturin Bali': { key: 'texturin', label: 'Texturin', src: texturinLogo },
}

export default function ProjectBrandMark({ company }: { company?: string }) {
  const brand = company ? BRAND_LOGOS[company] : undefined
  if (!brand) return null
  return <span className="project-brand-mark-frame" data-brand={brand.key}><img className="project-brand-mark" src={brand.src} alt={`Logo ${brand.label}`} /></span>
}
