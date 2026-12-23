import { describe, expect, it } from 'vitest'

import { amountWords, calculateInstallmentSchedule, installmentLabel, plannedInvoices } from './commercialFlow'
import type { ProjectDocumentRecord } from './projectDocuments'

const invoice = (total: number, over: Partial<ProjectDocumentRecord> = {}) => ({ id: crypto.randomUUID(), type: 'invoice', invoice_kind: 'PROGRESS', status: 'issued', revised_from_id: null, totals: { total }, ...over }) as ProjectDocumentRecord

describe('commercial flow', () => {
  it('spells rupiah amounts', () => {
    expect(amountWords(1_000_000)).toBe('satu juta')
    expect(amountWords(1_111)).toBe('seribu seratus sebelas')
    expect(amountWords(3_076_650)).toBe('tiga juta tujuh puluh enam ribu enam ratus lima puluh')
  })

  it('splits a deal into exact rupiah', () => {
    const schedule = calculateInstallmentSchedule(12_500_001, 30, 3)
    expect(schedule.map((entry) => entry.amount)).toEqual([3_750_000, 2_916_667, 2_916_667, 2_916_667])
    expect(schedule.reduce((sum, entry) => sum + entry.amount, 0)).toBe(12_500_001)
    expect(schedule.map((entry) => installmentLabel(entry, schedule))).toEqual(['DP 30%', 'Termin 2', 'Termin 3', 'Pelunasan'])
    expect(() => calculateInstallmentSchedule(100, 30, 25)).toThrow('maksimal 24')
  })

  it('lists what is still to be billed and marks the last one final', () => {
    const schedule = calculateInstallmentSchedule(10_000, 30, 2)
    expect(plannedInvoices(10_000, [], schedule).map((item) => item.amount)).toEqual([3_000, 3_500, 3_500])
    const dp = invoice(3_000, { invoice_kind: 'DP' })
    expect(plannedInvoices(10_000, [dp], schedule).map((item) => [item.label, item.amount, item.final])).toEqual([['Termin 2', 3_500, false], ['Pelunasan', 3_500, false]])
    expect(plannedInvoices(10_000, [dp, invoice(3_500)], schedule)).toEqual([expect.objectContaining({ label: 'Pelunasan', amount: 3_500, final: true })])
    expect(plannedInvoices(10_000, [dp, invoice(7_000, { invoice_kind: 'FINAL' })], schedule)).toEqual([])
  })

  it('does not count a draft revision beside the invoice it replaces', () => {
    const schedule = calculateInstallmentSchedule(10_000, 30, 1)
    const dp = invoice(3_000, { invoice_kind: 'DP' })
    const revision = invoice(3_000, { invoice_kind: 'DP', status: 'draft', revised_from_id: dp.id })
    expect(plannedInvoices(10_000, [dp, revision], schedule).map((item) => item.amount)).toEqual([7_000])
  })

  it('bills a cancelled instalment again', () => {
    const schedule = calculateInstallmentSchedule(10_000, 30, 1)
    expect(plannedInvoices(10_000, [invoice(3_000, { invoice_kind: 'DP', status: 'void' })], schedule).map((item) => item.amount)).toEqual([3_000, 7_000])
  })
})
