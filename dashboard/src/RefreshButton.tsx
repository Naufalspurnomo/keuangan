import { RefreshCw } from 'lucide-react'

export default function RefreshButton({ label, loading = false, disabled = loading, onClick }: {
  label: string
  loading?: boolean
  disabled?: boolean
  onClick: () => void
}) {
  return <button type="button" className="icon-button refresh-button" aria-label={label} title={label} aria-busy={loading || undefined} onClick={onClick} disabled={disabled}>
    <RefreshCw size={17} className={loading ? 'is-spinning' : undefined} aria-hidden="true" />
  </button>
}
