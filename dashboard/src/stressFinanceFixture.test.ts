import { describe, expect, it } from 'vitest'

import { isFinanceWorkspace } from './financeWorkspace'
import { seedStressFinanceWorkspace, STRESS_FIXTURE_COUNTS, stressFinanceFixtureRequested } from './stressFinanceFixture'
import { PROJECT_LOCAL_EXPENSE_CATEGORIES } from './transactionMappings'

describe('Project stress fixture', () => {
  it('enables stress data by default only on the local development hostname', () => {
    expect(stressFinanceFixtureRequested('', '127.0.0.1', true)).toBe(true)
    expect(stressFinanceFixtureRequested('', '127.0.0.1', false)).toBe(false)
    expect(stressFinanceFixtureRequested('', 'dashboard.hollawall.com', true)).toBe(false)
    expect(stressFinanceFixtureRequested('?fixture=stress', 'localhost', true)).toBe(true)
  })

  it('creates the requested deterministic company distribution as a valid workspace', () => {
    const first = seedStressFinanceWorkspace()
    const second = seedStressFinanceWorkspace()

    expect(first).toEqual(second)
    expect(first.projects).toHaveLength(238)
    expect(first.transactions.length).toBeGreaterThan(1_000)
    expect(first.transactions.some((row) => row.scope === 'project' && /^(?:DP \d+|Operasional Project|Bahan Alat)$/i.test(row.category ?? ''))).toBe(false)
    expect(first.transactions.some((row) => row.category === 'Tendon 1')).toBe(true)
    expect(first.transactions.some((row) => row.category === 'Tendon 2')).toBe(true)
    expect(first.transactions.filter((row) => row.direction === 'income').every((row) => /^(DP|Tendon [1-9]\d*|Pelunasan)$/.test(row.category ?? ''))).toBe(true)
    expect(first.transactions.filter((row) => row.direction === 'expense').every((row) => PROJECT_LOCAL_EXPENSE_CATEGORIES.some((category) => category === row.category))).toBe(true)
    expect(first.projects.some((project) => project.referral_name)).toBe(true)
    expect(first.transactions.some((row) => row.category === 'Bahan' && row.purchased_by)).toBe(true)
    expect(first.transactions.every((row) => !row.purchased_by || (row.direction === 'expense' && row.category === 'Bahan'))).toBe(true)
    expect(isFinanceWorkspace(first)).toBe(true)
    expect(new Set(first.projects.map((project) => project.name))).toHaveProperty('size', 238)
    expect(first.projects.every((project) => !/ Project \d{3}/.test(project.name))).toBe(true)
    expect(first.projects.some((project) => project.name.length > 48)).toBe(true)
    for (const [company, count] of Object.entries(STRESS_FIXTURE_COUNTS)) {
      expect(first.projects.filter((project) => project.company === company)).toHaveLength(count)
    }
  })
})
