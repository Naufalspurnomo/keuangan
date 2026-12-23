import React from 'react'
import ReactDOM from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import App from './App'
// Base application structure.
import './styles.css'
import './style.css'
import './live-snapshot.css'
// Feature layouts. Keep feature ownership local; visual decisions resolve below.
import './dashboard-enhancements.css'
import './dashboard-redesign.css'
import './business-report.css'
import './project-report-timeline.css'
import './calm-financial-palette.css'
import './financial-operating-room.css'
import './project-portfolio-ledger.css'
import './active-project-age-chart.css'
import './financial-operations-workspace.css'
// Legacy compatibility themes. Canonical tokens and primitives follow last.
import './reference-led-dark.css'
import './hollawall-brand.css'
import './finance-workspace-v2.css'
import './project-lifecycle-market-chart.css'
import './presensi-dashboard.css'
import './design-system.css'
import './finance-refined.css'
import './project-cash-summary.css'
import './document-paper.css'
import './pending-write-notice.css'
import './workspace-layout.css'
import './cash-desk.css'
import './operations.css'
import './agent.css'
import './quotation-invoice.css'
// Motion is intentionally last so it coordinates the assembled UI layers.
import './motion-system.css'

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 20_000 } } })

class WorkspaceErrorBoundary extends React.Component<React.PropsWithChildren, { error: Error | null }> {
  state: { error: Error | null } = { error: null }
  static getDerivedStateFromError(error: Error) { return { error } }
  render() {
    if (!this.state.error) return this.props.children
    return <main role="alert" style={{ maxWidth: 600, margin: '12vh auto', padding: 24 }}>
      <h1>Data belum bisa dibuka</h1>
      <p>{this.state.error.message}</p>
      <p>Data yang tersimpan tidak dihapus. Muat ulang setelah masalah diperbaiki.</p>
      <button type="button" onClick={() => window.location.reload()}>Muat ulang</button>
    </main>
  }
}

try {
  const storedTheme = localStorage.getItem('hollawall-theme')
  document.documentElement.dataset.theme = storedTheme === 'dark' || storedTheme === 'light'
    ? storedTheme
    : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
} catch {
  document.documentElement.dataset.theme = 'light'
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <WorkspaceErrorBoundary><App /></WorkspaceErrorBoundary>
    </QueryClientProvider>
  </React.StrictMode>,
)
