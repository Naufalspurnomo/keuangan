import type {
  CompanyId,
  FinanceProject,
  FinanceTransaction,
  FinanceWorkspace,
  ProjectStatus,
  WalletId,
} from './financeWorkspace'
import { PROJECT_LOCAL_EXPENSE_CATEGORIES } from './transactionMappings'

export const STRESS_FIXTURE_STORAGE_KEY = 'hollawall-finance-stress-v4'
export const STRESS_FIXTURE_AT = '2026-10-28T12:00:00.000Z'
export const STRESS_FIXTURE_COUNTS: Readonly<Record<CompanyId, number>> = {
  Holla: 39,
  Hojja: 69,
  'Texturin Bali': 47,
  'Texturin Surabaya': 83,
}

const COMPANY_WALLET: Readonly<Record<CompanyId, WalletId>> = {
  Holla: 'CV HB',
  Hojja: 'CV HB',
  'Texturin Bali': 'TX Bali',
  'Texturin Surabaya': 'TX SBY',
}
const COMPANIES = Object.keys(STRESS_FIXTURE_COUNTS) as CompanyId[]
const CLIENTS = [
  'Arunika Hospitality', 'Bumi Rasa', 'Cakrawala Properti', 'Dahayu Retail',
  'Elang Nusantara', 'Fajar Edukasi', 'Griya Sentosa', 'Harmoni Anak',
  'Indrapura Living', 'Jenggala Inovasi', 'Kirana Wellness', 'Laras Boga',
] as const
const REFERRALS = ['Adit Pratama', 'Rani Putri', 'Bagas Wicaksono', 'Nadia Putri'] as const
const PURCHASERS = ['Naufal', 'Dimas', 'Rani', 'Ayu'] as const
const PROJECT_SITES = [
  'Hotel Arunika Sanur', 'Kampus Cakrawala Renon', 'Pasar Bumi Rasa Tunjungan',
  'Griya Sentosa Darmo', 'Klinik Kirana Ubud', 'Pusat Kreatif Jenggala',
  'Resor Harmoni Nusa Dua', 'Perpustakaan Fajar Diponegoro', 'Ruang Publik Indrapura',
] as const
const PROJECT_SCOPES: Readonly<Record<CompanyId, readonly string[]>> = {
  Holla: [
    'Mural lobi utama', 'Mural fasad timur', 'Aktivasi ruang komunal',
    'Wayfinding area publik', 'Instalasi dinding cerita', 'Mural koridor keluarga',
    'Aktivasi peluncuran', 'Lukis area bermain', 'Mural tangga utama',
    'Instalasi gerbang acara', 'Mural ruang pertemuan', 'Aktivasi pop-up akhir pekan',
  ],
  Hojja: [
    'Produksi panggung utama', 'Instalasi area pengalaman', 'Set galeri temporer',
    'Fabrikasi gerai pameran', 'Produksi ruang peluncuran', 'Instalasi atrium tengah',
    'Set konferensi tahunan', 'Fabrikasi area retail', 'Produksi paviliun komunitas',
    'Instalasi perpustakaan', 'Set restoran utama', 'Produksi ruang inovasi',
  ],
  'Texturin Bali': [
    'Finishing kapur fasad', 'Tekstur travertine lobi', 'Finishing dinding suite',
    'Tekstur koridor taman', 'Finishing area resepsionis', 'Tekstur ruang perawatan',
    'Finishing paviliun utama', 'Tekstur dinding kolam', 'Finishing restoran tepi taman',
    'Tekstur gerbang masuk', 'Finishing ruang komunal', 'Tekstur galeri utama',
  ],
  'Texturin Surabaya': [
    'Finishing semen ekspos', 'Tekstur batu lobi', 'Finishing fasad komersial',
    'Tekstur koridor utama', 'Finishing ruang direksi', 'Tekstur area penerima',
    'Finishing dinding retail', 'Tekstur atrium tengah', 'Finishing ruang pertemuan',
    'Tekstur gerbang kawasan', 'Finishing area kuliner', 'Tekstur galeri penjualan',
  ],
}
const DAY_MS = 86_400_000

function randomGenerator(seed: number) {
  let value = seed >>> 0
  return () => {
    value += 0x6D2B79F5
    let next = value
    next = Math.imul(next ^ next >>> 15, next | 1)
    next ^= next + Math.imul(next ^ next >>> 7, next | 61)
    return ((next ^ next >>> 14) >>> 0) / 4_294_967_296
  }
}

function randomInteger(random: () => number, minimum: number, maximum: number) {
  return Math.floor(random() * (maximum - minimum + 1)) + minimum
}

function randomItem<T>(random: () => number, values: readonly T[]) {
  return values[randomInteger(random, 0, values.length - 1)]
}

function isoDate(value: Date) {
  return value.toISOString().slice(0, 10)
}

function addDays(value: Date, days: number) {
  return new Date(value.getTime() + days * DAY_MS)
}

function shuffledStatuses(random: () => number, count: number): ProjectStatus[] {
  const active = Math.round(count * 0.62)
  const completed = Math.round(count * 0.32)
  const values: ProjectStatus[] = [
    ...Array<ProjectStatus>(active).fill('active'),
    ...Array<ProjectStatus>(completed).fill('completed'),
    ...Array<ProjectStatus>(count - active - completed).fill('cancelled'),
  ]
  for (let index = values.length - 1; index > 0; index -= 1) {
    const target = randomInteger(random, 0, index)
    ;[values[index], values[target]] = [values[target], values[index]]
  }
  return values
}

export function stressFinanceFixtureRequested(
  search = window.location.search,
  hostname = window.location.hostname,
  development = import.meta.env.DEV,
) {
  return new URLSearchParams(search).get('fixture') === 'stress'
    || (development && hostname === '127.0.0.1')
}

export function workspaceStorageKey() {
  return stressFinanceFixtureRequested() ? STRESS_FIXTURE_STORAGE_KEY : 'hollawall-finance-demo-v3'
}

export function seedStressFinanceWorkspace(seed = 20_261_201): FinanceWorkspace {
  const random = randomGenerator(seed)
  const projects: FinanceProject[] = []
  const transactions: FinanceTransaction[] = []
  const earliestStart = new Date('2026-01-02T00:00:00.000Z')
  const latestStart = new Date('2026-09-30T00:00:00.000Z')
  const snapshotDate = new Date('2026-10-28T00:00:00.000Z')
  const availableStartDays = Math.floor((latestStart.getTime() - earliestStart.getTime()) / DAY_MS)

  for (const company of COMPANIES) {
    const statuses = shuffledStatuses(random, STRESS_FIXTURE_COUNTS[company])
    statuses.forEach((status, projectIndex) => {
      const sequence = projectIndex + 1
      const code = `${company.toLowerCase().replaceAll(' ', '-')}-${String(sequence).padStart(3, '0')}`
      const startedAt = addDays(earliestStart, randomInteger(random, 0, availableStartDays))
      const maximumCompletionDays = Math.max(10, Math.floor((snapshotDate.getTime() - startedAt.getTime()) / DAY_MS))
      const completedAt = status === 'completed'
        ? addDays(startedAt, randomInteger(random, 10, Math.min(150, maximumCompletionDays)))
        : null
      const scope = PROJECT_SCOPES[company][(sequence - 1) % PROJECT_SCOPES[company].length]
      const site = PROJECT_SITES[Math.floor((sequence - 1) / PROJECT_SCOPES[company].length)]
      const name = `${scope} — ${site}`
      const project: FinanceProject = {
        id: `stress-${code}`,
        name,
        company,
        wallet: COMPANY_WALLET[company],
        status,
        started_on: isoDate(startedAt),
        completed_on: completedAt ? isoDate(completedAt) : null,
        client: randomItem(random, CLIENTS),
        ...(sequence % 4 === 0 ? { referral_name: REFERRALS[(sequence / 4 - 1) % REFERRALS.length] } : {}),
        contract_value: randomInteger(random, 50, 1_800) * 500_000,
        notes: 'Data uji kepadatan Project.',
        created_at: `${isoDate(startedAt)}T02:00:00.000Z`,
        updated_at: STRESS_FIXTURE_AT,
      }
      projects.push(project)

      const transactionEnd = completedAt ?? snapshotDate
      const transactionDays = Math.max(0, Math.floor((transactionEnd.getTime() - startedAt.getTime()) / DAY_MS))
      const transactionCount = status === 'cancelled' ? 0 : randomInteger(random, 0, 14)
      for (let transactionIndex = 1; transactionIndex <= transactionCount; transactionIndex += 1) {
        const direction = transactionIndex === 1 || random() < 0.38 ? 'income' : 'expense'
        const transactionDate = addDays(startedAt, randomInteger(random, 0, transactionDays))
        const category = direction === 'income' ? ['DP', 'Tendon 1', 'Tendon 2', 'Pelunasan'][(transactionIndex - 1) % 4] : PROJECT_LOCAL_EXPENSE_CATEGORIES[(transactionIndex - 1) % PROJECT_LOCAL_EXPENSE_CATEGORIES.length]
        transactions.push({
          id: `stress-tx-${code}-${String(transactionIndex).padStart(2, '0')}`,
          date: isoDate(transactionDate),
          direction,
          amount: randomInteger(random, 1, 300) * 250_000,
          scope: 'project',
          wallet: project.wallet,
          company: project.company,
          project_id: project.id,
          office_category: null,
          category,
          ...(direction === 'expense' && category === 'Bahan' ? { purchased_by: PURCHASERS[(sequence + transactionIndex) % PURCHASERS.length] } : {}),
          notes: `${direction === 'income' ? 'Termin' : 'Biaya'} ${name}`,
          created_at: `${isoDate(transactionDate)}T03:00:00.000Z`,
          updated_at: `${isoDate(transactionDate)}T03:00:00.000Z`,
        })
      }
    })
  }

  return {
    version: 3,
    mode: 'demo',
    projects,
    transactions,
    debts: [],
    audit: [],
    updated_at: STRESS_FIXTURE_AT,
  }
}
