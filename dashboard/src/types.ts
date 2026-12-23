export type Freshness = 'fresh' | 'aging' | 'stale'

export interface SheetsSync {
  status: 'synced' | 'pending' | 'failed' | 'disabled'
  last_synced_at: string | null
}

export interface DashboardMeta {
  sheets_sync?: SheetsSync
  as_of: string
  data_through?: string | null
  source?: string
  source_status?: 'live' | 'refreshing' | 'degraded' | 'browser-cache'
  freshness: Freshness
  data_completeness: {
    valid_rows: number
    invalid_rows: number
    completeness_pct: number
  }
}

export interface Transaction {
  id: number
  source_key?: string
  transaction_date: string
  transaction_type: string
  amount: number
  admin_fee?: number
  purchased_by?: string | null
  wallet: string
  company: string
  project: string | null
  project_id?: string | null
  canonical_transaction_id?: string | null
  canonical_transaction_root_id?: string | null
  transaction_version?: number | null
  project_raw?: string | null
  scope?: 'project' | 'office' | 'internal_transfer'
  notes?: string
  internal_movement?: boolean
  transfer_scope?: 'internal' | 'external'
  invalid_reason?: string
  updated_at?: string
  office_category?: string
  category?: string | null
  recorded_by?: string | null
  input_source?: string | null
  evidence_source?: 'manual' | 'message' | 'media_ocr'
  ocr_mode?: string | null
  ocr_confidence?: string | null
}

export interface QualityRow {
  source_key: string
  invalid_reason: string
}

export interface Overview {
  metrics: {
    cash_balance: number
    operating_inflow: number
    operating_outflow: number
    net_operating_cashflow: number
    open_internal_debt: number
    project_cashflow: number
  }
  counts: { valid_rows: number; invalid_rows: number }
  labels: Record<string, string>
  drilldowns: Record<string, string>
}
