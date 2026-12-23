import { Fragment, type ReactNode } from 'react'

/** Small, safe Markdown: text becomes React nodes, never HTML, and links stay plain text. */
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return <strong key={index}>{part.slice(2, -2)}</strong>
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) return <code key={index}>{part.slice(1, -1)}</code>
    return <Fragment key={index}>{part}</Fragment>
  })
}

const tableRow = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim())
const isDivider = (line: string | undefined) => Boolean(line?.includes('-') && line.includes('|') && /^[\s|:-]+$/.test(line))
const numeric = (value: string) => /^[-−(]?\s*(Rp\s?)?[-−]?[\d.,]+\s*%?\)?$/.test(value.replace(/\*\*/g, ''))
const BULLET = /^\s*[-*•]\s+/
const NUMBERED = /^\s*\d+[.)]\s+/
const HEADING = /^#{1,6}\s+/

export default function AgentMarkdown({ text }: { text: string }) {
  const lines = text.replace(/\r/g, '').split('\n')
  const blocks: ReactNode[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index]
    const key = index
    if (!line.trim()) { index += 1; continue }
    if (line.includes('|') && isDivider(lines[index + 1])) {
      const head = tableRow(line)
      const rows: string[][] = []
      index += 2
      while (index < lines.length && lines[index].includes('|')) { rows.push(tableRow(lines[index])); index += 1 }
      const right = head.map((_, column) => rows.length > 0 && rows.every((row) => !row[column] || numeric(row[column])))
      blocks.push(<div className="agent-table" key={key} tabIndex={0} role="region" aria-label="Tabel jawaban"><table>
        <thead><tr>{head.map((cell, column) => <th key={column} className={right[column] ? 'is-number' : undefined}>{inline(cell)}</th>)}</tr></thead>
        <tbody>{rows.map((row, position) => <tr key={position}>{head.map((_, column) => <td key={column} className={right[column] ? 'is-number' : undefined}>{inline(row[column] ?? '')}</td>)}</tr>)}</tbody>
      </table></div>)
      continue
    }
    const marker = BULLET.test(line) ? BULLET : NUMBERED.test(line) ? NUMBERED : null
    if (marker) {
      const items: string[] = []
      const start = Number.parseInt(line, 10)
      while (index < lines.length && lines[index].trim() && (marker.test(lines[index]) || /^\s{2,}\S/.test(lines[index]))) {
        if (marker.test(lines[index])) items.push(lines[index].replace(marker, ''))
        else items[items.length - 1] += `\n${lines[index].trim().replace(BULLET, '· ')}`
        index += 1
      }
      const content = items.map((item, position) => <li key={position}>{inline(item)}</li>)
      blocks.push(marker === BULLET ? <ul key={key}>{content}</ul> : <ol key={key} start={Number.isNaN(start) ? 1 : start}>{content}</ol>)
      continue
    }
    if (HEADING.test(line)) { blocks.push(<h3 key={key}>{inline(line.replace(HEADING, ''))}</h3>); index += 1; continue }
    const paragraph = [line]
    index += 1
    while (index < lines.length && lines[index].trim() && !BULLET.test(lines[index]) && !NUMBERED.test(lines[index]) && !HEADING.test(lines[index])
      && !(lines[index].includes('|') && isDivider(lines[index + 1]))) { paragraph.push(lines[index]); index += 1 }
    blocks.push(<p key={key}>{inline(paragraph.join('\n'))}</p>)
  }
  return <div className="agent-markdown">{blocks}</div>
}
