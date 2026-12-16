import ProjectPresensiPanel from './ProjectPresensiPanel'

import {
  projectProfitAndLoss,
  type CompanyId,
  type FinanceProject,
  type FinanceWorkspace,
  type ProjectInput,
} from './financeWorkspace'
import { IDR } from './financeView'
import type { ProjectDraft, ProjectRecord, ProductionProjectStatus } from './projectDocuments'
import { canonicalIssuerKey, normalizeCanonicalPair } from './transactionMappings'

function localCompany(company: string): CompanyId {
  if (company === 'HOJJA') return 'Hojja'
  if (company === 'TEXTURIN-Surabaya') return 'Texturin Surabaya'
  if (company === 'TEXTURIN-Bali') return 'Texturin Bali'
  return 'Holla'
}

export function localProjectRecord(project: FinanceProject): ProjectRecord & { referral_name?: string } {
  const pair = normalizeCanonicalPair(project.wallet, project.company)
  const wallet = pair?.wallet ?? 'CV HB(101)'
  const company = pair?.company ?? 'HOLLA'
  return {
    id: project.id,
    name: project.name,
    client_name: project.client,
    client_company: project.client_company ?? '',
    referral_name: project.referral_name,
    client_address: project.client_address ?? '',
    client_contact: project.client_contact ?? '',
    issuer_key: canonicalIssuerKey(wallet, company),
    wallet,
    company,
    status: project.status,
    started_on: project.started_on,
    completed_on: project.completed_on,
    contract_notes: project.notes,
    lock_version: 1,
    archived_at: null,
    created_at: project.created_at,
    updated_at: project.updated_at,
  }
}

export function localProjectInput(draft: ProjectDraft & { referral_name?: string }, current?: FinanceProject): ProjectInput {
  return {
    name: draft.name,
    company: localCompany(draft.company),
    status: draft.status,
    started_on: draft.started_on,
    completed_on: draft.completed_on,
    client: draft.client_name,
    client_company: draft.client_company,
    referral_name: draft.referral_name ?? current?.referral_name,
    client_address: draft.client_address,
    client_contact: draft.client_contact,
    contract_value: current?.contract_value ?? null,
    notes: draft.contract_notes,
  }
}

export function localProjectTransactionContext(project: FinanceProject): FinanceProject {
  const pair = normalizeCanonicalPair(project.wallet, project.company)
  return pair ? { ...project, write_mapping: { ...pair, project: project.id } } : project
}

export function LocalProjectPresensiPanel({ project }: { project: FinanceProject }) {
  return <ProjectPresensiPanel project={project} local />
}

export function LocalProjectProfitabilityPanel({ project, workspace }: { project: FinanceProject; workspace: Readonly<FinanceWorkspace> }) {
  const result = projectProfitAndLoss(project, workspace.transactions, true)
  return <section className="project-context-panel local-profitability-panel">
    <header><h2>Laba rugi Project</h2><p>Perhitungan dari transaksi yang tertaut langsung ke {project.name}.</p></header>
    <div className="project-profitability-metrics" aria-label={`Laba rugi ${project.name}`}>
      <article><small>Pemasukan</small><strong className="positive">{IDR.format(result.income)}</strong></article>
      <article><small>Pengeluaran</small><strong className="negative">{IDR.format(result.expense)}</strong></article>
      <article><small>Laba kotor</small><strong className={result.net >= 0 ? 'positive' : 'negative'}>{IDR.format(result.net)}</strong></article>
      <article><small>Bagian investor (5% pemasukan)</small><strong>{IDR.format(result.investorShare)}</strong></article>
      <article><small>Laba bersih</small><strong className={(result.netAfterInvestor ?? result.net) >= 0 ? 'positive' : 'negative'}>{IDR.format(result.netAfterInvestor ?? result.net)}</strong></article>
    </div>
  </section>
}

export function localStatusProjectInput(project: FinanceProject, status: ProductionProjectStatus, completedOn: string | null): ProjectInput {
  return {
    name: project.name,
    company: project.company,
    status,
    started_on: project.started_on,
    completed_on: status === 'completed' ? completedOn : null,
    client: project.client,
    client_company: project.client_company,
    referral_name: project.referral_name,
    client_address: project.client_address,
    client_contact: project.client_contact,
    contract_value: project.contract_value,
    notes: project.notes,
  }
}
