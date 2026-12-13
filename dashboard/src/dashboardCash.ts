import { sumMoney, transactionCash, type FinanceTransaction } from './financeWorkspace'

export function movement(rows: FinanceTransaction[]) {
  const amounts = rows.map(transactionCash)
  const income = sumMoney(amounts.map(item => item.income), 'kas masuk')
  const expense = sumMoney(amounts.map(item => item.expense), 'kas keluar')
  return { income, expense, net: income - expense }
}

export function groupMovement(rows: FinanceTransaction[], keyOf: (row: FinanceTransaction) => string) {
  const groups = new Map<string, FinanceTransaction[]>()
  for (const row of rows) {
    const key = keyOf(row)
    const group = groups.get(key)
    if (group) group.push(row)
    else groups.set(key, [row])
  }
  return Array.from(groups, ([key, entries]) => ({ key, rows: entries, ...movement(entries) }))
}

const monthFormat = new Intl.DateTimeFormat('id-ID', { month: 'long', year: 'numeric', timeZone: 'UTC' })

export function cashMonths(rows: FinanceTransaction[], end: string) {
  const [year, month] = end.split('-').map(Number)
  const groups = new Map(groupMovement(rows, row => row.date.slice(0, 7)).map(group => [group.key, group]))
  return Array.from({ length: 12 }, (_, i) => {
    const date = new Date(Date.UTC(year, month - 12 + i, 1))
    const key = date.toISOString().slice(0, 7)
    return { label: monthFormat.format(date), ...(groups.get(key) ?? { key, rows: [], income: 0, expense: 0, net: 0 }) }
  })
}
