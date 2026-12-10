import { afterEach, describe, expect, it, vi } from 'vitest'

import { seedFinanceWorkspace, type FinanceTransaction } from './financeWorkspace'
import { exportProjectCashPdf } from './projectCashPdf'

afterEach(() => vi.restoreAllMocks())

describe('exportProjectCashPdf', () => {
  it('produces a real PDF download named after the project', async () => {
    const workspace = seedFinanceWorkspace()
    const project = workspace.projects[0]
    const template = workspace.transactions.find((row) => row.project_id === project.id)!
    const rows: FinanceTransaction[] = [
      { ...template, id: 'in', direction: 'income', amount: 1_500_000, admin_fee: 0, category: 'DP' },
      { ...template, id: 'out', direction: 'expense', amount: 400_000, admin_fee: 25_000, category: 'Bahan' },
    ]

    const created: Blob[] = []
    const downloads: string[] = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => {
      created.push(blob as Blob)
      return 'blob:test'
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(this.download)
    })

    await exportProjectCashPdf(project, rows)

    expect(downloads).toHaveLength(1)
    expect(downloads[0]).toMatch(/^rincian-kas-.*\.pdf$/)
    const blob = created[0] as Blob
    expect(blob.type).toBe('application/pdf')
    const bytes = new Uint8Array(await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as ArrayBuffer)
      reader.onerror = () => reject(reader.error)
      reader.readAsArrayBuffer(blob)
    }))
    expect(bytes.length).toBeGreaterThan(1000)
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-')
  })

  it('sanitizes unsafe characters in the download name', async () => {
    const workspace = seedFinanceWorkspace()
    const project = { ...workspace.projects[0], name: 'Wall/Feature: "Bali"?' }
    const names: string[] = []
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download)
    })

    await exportProjectCashPdf(project, [])

    expect(names[0]).toBe('rincian-kas-Wall-Feature-Bali-.pdf')
  })
})
