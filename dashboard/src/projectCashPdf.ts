import type { FinanceProject, FinanceTransaction } from './financeWorkspace'
import { projectProfitAndLoss, transactionTotal } from './financeWorkspace'
import { IDR } from './financeView'

const pdfCurrency = (value: number) => IDR.format(value).replace(/\u00a0/g, ' ')
const pdfText = (value: string) => value.replace(/[·−–—]/g, '-')

type CashBreakdownLine = { label: string; count: number; total: number }

function cashBreakdown(rows: FinanceTransaction[], direction: FinanceTransaction['direction']): CashBreakdownLine[] {
  const grouped = new Map<string, CashBreakdownLine>()
  rows.filter((row) => row.direction === direction).forEach((row) => {
    const label = (row.category || row.office_category || 'Tanpa kategori').trim() || 'Tanpa kategori'
    const current = grouped.get(label) ?? { label, count: 0, total: 0 }
    current.count += 1
    current.total += transactionTotal(row)
    grouped.set(label, current)
  })
  return [...grouped.values()].sort((left, right) => right.total - left.total || left.label.localeCompare(right.label, 'id-ID'))
}

function downloadBlob(bytes: BlobPart, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([bytes], { type }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  anchor.click()
  URL.revokeObjectURL(url)
}

export async function exportProjectCashPdf(project: FinanceProject, rows: FinanceTransaction[]) {
  const [{ jsPDF }, autoTableModule] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const autoTable = autoTableModule.default
  const report = projectProfitAndLoss(project, rows, true)
  const income = cashBreakdown(rows, 'income')
  const expenses = cashBreakdown(rows, 'expense')
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' })
  doc.setTextColor(23, 62, 77)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(18)
  doc.text('Rincian Kas Project', 14, 17)
  doc.setFontSize(11)
  doc.text(pdfText(project.name), 14, 25)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  doc.setTextColor(90, 100, 103)
  doc.text(pdfText(`${project.company} - ${project.wallet} - Seluruh periode`), 14, 32)

  const body: string[][] = []
  const addSection = (title: string, lines: CashBreakdownLine[], totalLabel: string, total: number) => {
    body.push([{ content: title, colSpan: 3 } as unknown as string, '', ''])
    lines.forEach((line) => body.push([pdfText(line.label), `${line.count} transaksi`, pdfCurrency(line.total)]))
    body.push([pdfText(totalLabel), '', pdfCurrency(total)])
  }
  addSection('Pemasukan Project', income, 'Total pemasukan', report.income)
  addSection('Pengeluaran Project', expenses, 'Total pengeluaran', report.expense)
  body.push(['Akumulasi kas', '', pdfCurrency(report.net)])
  body.push(['Bagian investor (5% dari pemasukan)', '', report.investorRate ? `-${pdfCurrency(report.investorShare)}` : 'Tidak berlaku'])
  body.push(['Laba bersih setelah investor', '', pdfCurrency(report.netAfterInvestor ?? report.net)])
  const margin = report.income > 0 ? ((report.netAfterInvestor ?? report.net) / report.income) * 100 : 0
  body.push(['Margin laba', '', `${margin.toLocaleString('id-ID', { maximumFractionDigits: 2 })}%`])

  autoTable(doc, {
    startY: 40,
    head: [['Uraian', 'Rincian', 'Jumlah']],
    body,
    theme: 'grid',
    styles: { fontSize: 9, cellPadding: 3, textColor: [23, 62, 77] },
    headStyles: { fillColor: [23, 62, 77], textColor: [255, 255, 255] },
    columnStyles: { 0: { cellWidth: 70 }, 1: { cellWidth: 28 }, 2: { cellWidth: 50, halign: 'right' } },
    didParseCell: (data) => {
      const value = String(data.cell.raw ?? '')
      if (value === 'Pemasukan Project' || value === 'Pengeluaran Project') {
        data.cell.styles.fillColor = [231, 241, 242]
        data.cell.styles.fontStyle = 'bold'
      }
      if (value === 'Total pemasukan' || value === 'Total pengeluaran' || value === 'Laba bersih setelah investor') {
        data.cell.styles.fontStyle = 'bold'
      }
    },
  })
  const baseName = project.name.trim().replace(/[<>:"/\\|?*]+/g, '-').replace(/\s+/g, '-').replace(/-{2,}/g, '-').slice(0, 80) || 'project'
  downloadBlob(doc.output('arraybuffer'), `rincian-kas-${baseName}.pdf`, 'application/pdf')
}
