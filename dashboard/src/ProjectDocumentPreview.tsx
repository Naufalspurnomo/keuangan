import hojjaMaster from './assets/hojja-master.png'
import hollawallWave from './assets/hollawall-footer-art.png'
import hollawallMaster from './assets/hollawall-master.png'
import hollawallSignoff from './assets/hollawall-signoff.png'
import texturinBaliMaster from './assets/texturin-bali-master.png'
import texturinSignoff from './assets/texturin-evanvun-signoff.png'
import texturinSurabayaMaster from './assets/texturin-surabaya-master.png'
import { amountWords } from './commercialFlow'
import { commercialPolicy, type TemplateKey } from './commercialDocumentPolicy'
import { previewTotals, projectTemplateKey } from './commercialDocumentViewModel'
import {
  documentTypeLabel,
  type CalculatedDocumentLine,
  type DocumentTotals,
  type ProjectDocumentDraft,
  type ProjectDocumentRecord,
  type ProjectRecord,
} from './projectDocuments'

const MONEY = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 })
const MONTH = new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' })
const MASTER: Record<TemplateKey, string> = {
  hollawall: hollawallMaster,
  hojja: hojjaMaster,
  texturin: texturinSurabayaMaster,
  'texturin-surabaya': texturinSurabayaMaster,
  'texturin-bali': texturinBaliMaster,
}
const WATERMARK: Record<string, string> = { draft: 'DRAF', void: 'BATAL', superseded: 'DIGANTI' }

const money = (value: number) => `${value < 0 ? '-' : ''}Rp\u00a0${MONEY.format(Math.abs(value))}`
const decimal = (value: string) => (/^\d+\.\d+$/.test(value) ? value.replace(/0+$/, '').replace(/\.$/, '') : value).replace('.', ',')

/** Each brand writes its dates its own way. */
function dateLabel(value: string | null, template: TemplateKey) {
  const [, year, month, day] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? '') ?? []
  if (!year) return value || '—'
  if (template === 'hollawall') return `${MONTH.format(new Date(`${value}T00:00:00Z`))} ${Number(day)} ${year}`
  return [day, month, year].join(template === 'hojja' ? '/' : '.')
}

function lineQuantity(line: CalculatedDocumentLine, template: TemplateKey) {
  const quantity = decimal(String(line.display_quantity || line.billed_area_m2 || line.quantity || '0'))
  return template === 'hojja' ? quantity : `${quantity} ${line.unit === 'm2' ? 'm²' : line.unit}`
}

function payer(project: ProjectRecord) {
  const company = project.client_company.trim()
  const person = project.client_name.trim()
  if (!company || !person || company.toLowerCase() === person.toLowerCase()) return company || person
  return `${company} (${person})`
}

/** The ordered work an instalment invoice belongs to. */
export interface PreviewAgreement {
  order: ProjectDocumentRecord
  depositPercent?: number
  validDays?: number
}

function days(from: string, until: string | null) {
  return until ? Math.round((Date.parse(`${until}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) : 0
}

const INSTALMENT = /^(DP|Uang muka|Termin \d+|Pelunasan|Sisa tagihan)\b/i

/** An instalment lists the agreed work and asks for its share; a bill worded by hand stays as written. */
function instalmentLabel(document: ProjectDocumentDraft | ProjectDocumentRecord, billed: DocumentTotals, agreed: DocumentTotals, deposit: number, name: string) {
  const [line] = billed.lines
  if (document.type !== 'invoice' || billed.lines.length !== 1 || Number(line.quantity) !== 1 || line.discount || billed.document_discount || billed.tax || !agreed.lines.length) return null
  const label = INSTALMENT.exec(line.description.trim())?.[1]
  if (!label) return null
  if (!/^(DP|Uang muka)$/i.test(label)) return { label, percent: 0 }
  return Math.round(agreed.total * deposit / 100) === billed.total ? { label: `${name} ${deposit}%`, percent: deposit } : { label: name, percent: 0 }
}

interface PreviewProps {
  project: ProjectRecord
  document: ProjectDocumentDraft | ProjectDocumentRecord
  title?: string
  invoiceNumber?: string
  agreement?: PreviewAgreement
  /** For a quotation, which has its own statuses. */
  status?: ProjectDocumentRecord['status']
}

/** The same sheet the PDF prints. It grows with its content instead of scrolling inside the page. */
export default function ProjectDocumentPreview({ project, document, title, invoiceNumber, agreement, status: shownStatus }: PreviewProps) {
  const template = projectTemplateKey(project, document.template_key)
  const policy = commercialPolicy(template)
  const heading = title ?? documentTypeLabel(document.type)
  const billed = previewTotals(document, template)
  const status = shownStatus ?? ('status' in document ? document.status : 'draft')
  const receipt = document.type === 'receipt'
  const offer = document.type === 'sales_order'
  const hollawall = template === 'hollawall'
  const hojja = template === 'hojja'
  const texturin = !hollawall && !hojja
  const chosen = Number(agreement?.depositPercent ?? document.deposit_percent)
  const deposit = Number.isFinite(chosen) && chosen > 0 && chosen < 100 ? chosen : policy.default_deposit_percent
  const instalment = agreement ? instalmentLabel(document, billed, agreement.order.totals, deposit, policy.labels.deposit) : null
  const totals = instalment ? agreement!.order.totals : billed
  const taxPercent = instalment ? agreement!.order.tax_percent : document.tax_percent

  // One sum of money: quantity and price only repeat it.
  const simple = document.type === 'invoice' && totals.lines.every((line) => Number(line.quantity) === 1 && !line.discount && (!line.pricing_mode || line.pricing_mode === 'legacy_generic'))
  const area = totals.lines.length > 0 && totals.lines.every((line) => line.unit === 'm²' || line.unit === 'm2')
  const quantityLabel = area || hojja ? (offer ? policy.labels.quantity : policy.labels.invoice_quantity ?? policy.labels.quantity) : 'QTY'
  const quantityHead = !simple && <th>{quantityLabel}</th>
  const priceHead = !simple && !hojja && <th>{area || texturin ? policy.labels.unit_price : 'HARGA'}</th>

  const number = ('number' in document && document.number) || 'Draf'
  const issued = dateLabel(document.issue_date, template)
  const due = document.type === 'invoice' && document.due_date ? dateLabel(document.due_date, template) : ''
  const numberName = receipt ? 'RECEIPT NO:' : document.type === 'invoice' ? 'INVOICE NO:' : heading === 'Quotation' ? 'QUOTATION NO:' : 'ORDER NO:'
  const facts = (hollawall ? [['Tanggal :', issued], ['Letter No. :', number], ['Jatuh tempo :', due]]
    : hojja ? [['Date:', issued], ['Letter ID:', number], ['Due date:', due]]
      : [[numberName, number], ['DATE:', issued], ['DUE DATE:', due]]).filter(([, value]) => value)

  const totalName = hollawall ? 'TOTAL' : 'Total'
  const rows: Array<[string, string, number]> = []
  if (totals.document_discount > 0 || totals.tax > 0) rows.push(['', 'Subtotal', totals.subtotal])
  if (totals.document_discount > 0) rows.push(['is-discount', 'Diskon', -totals.document_discount])
  if (totals.tax > 0) rows.push(['', `Pajak ${decimal(taxPercent)}%`, totals.tax])
  let bar: [string, number] = [totalName, totals.total]
  if (instalment) {
    if (!hojja || rows.length > 0 || totals.lines.length > 1) rows.push(['', totalName, totals.total])
    if (hojja) rows.push(['is-italic', instalment.label, billed.total])
    bar = [hojja ? `Total ${instalment.label.startsWith(policy.labels.deposit) ? 'DP' : instalment.label}` : instalment.label, billed.total]
  } else if (offer && !texturin) {
    const name = `${policy.labels.deposit} ${deposit}%`
    const amount = Math.round(totals.total * deposit / 100)
    if (hojja) rows.push(['is-italic', name, amount])
    else { rows.push(['', totalName, totals.total]); bar = [name, amount] }
  }

  const given = offer ? days(document.issue_date, document.valid_until) : agreement?.validDays ?? 0
  const validDays = given > 0 ? given : policy.default_validity_days
  const fill = (term: string) => term.replace('{percent}', String(deposit)).replace('{days}', String(validDays))
    .replace('{validity}', validDays % 7 ? `${validDays} hari` : `${validDays / 7} minggu`)
  const offered = offer || (hollawall && Boolean(instalment?.percent))
  const terms = [...(offered ? policy.terms.offer : []), ...policy.terms.always].map(fill)
  const extra = [document.payment_terms.trim(), document.notes.trim()].filter(Boolean)
  const words = billed.total > 0 ? `${amountWords(billed.total)} rupiah` : ''
  const paidOn = [...new Set(document.allocations.map((item) => item.transaction_date).filter(Boolean))] as string[]
  // The account itself comes from the company profile when the PDF is made.
  const bank = texturin
    ? <div className="paper-bank"><p><strong>BANK DETAILS</strong></p><p>Account Name: ••••••••</p><p>Account No.: ••••••••</p></div>
    : <p className="paper-account">Account No. •••••••• {hojja ? 'an' : 'an.'} ••••••••</p>
  const client = document.client_signatory.trim()
  const prepared = document.prepared_by.trim()

  return <div className="paper-frame"><article className="paper brand-document" data-template={template} data-kind={offer ? 'offer' : document.type} data-page-size={policy.page_size} aria-label={`Pratinjau ${heading}`}>
    <img className="commercial-template-master paper-art-top" src={MASTER[template]} alt="" draggable={false} />
    {!texturin && <img className="paper-art-bottom" src={hollawall ? hollawallWave : MASTER[template]} alt="" draggable={false} />}
    {WATERMARK[status] && <span className="paper-watermark" aria-hidden="true">{WATERMARK[status]}</span>}
    <div className="paper-body">
      <header className="paper-head"><h2>{heading}</h2></header>
      <div className="paper-parties">
        {receipt ? <span /> : <dl>
          <div><dt>{texturin ? 'TO' : 'To'}</dt><dd>{payer(project) || '—'}</dd></div>
          <div><dt>{texturin ? 'PROJECT' : 'Project'}</dt><dd>{project.name || '—'}</dd></div>
        </dl>}
        <dl className="paper-numbers">{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      </div>
      {receipt ? <>
        <div className="paper-amount"><strong>{money(billed.total)}</strong>{words && <span>{words[0].toUpperCase() + words.slice(1)}</span>}</div>
        <dl className="paper-facts">
          <div><dt>Diterima dari</dt><dd>{payer(project) || 'Klien'}</dd></div>
          <div><dt>Untuk pembayaran</dt><dd>{invoiceNumber && <>Invoice {invoiceNumber}<br /></>}Project {project.name}</dd></div>
          {paidOn.length > 0 && <div><dt>Tanggal bayar</dt><dd>{paidOn.map((value) => dateLabel(value, template)).join(', ')}</dd></div>}
          {document.notes.trim() && <div><dt>Catatan</dt><dd>{document.notes.trim()}</dd></div>}
        </dl>
      </> : <>
        <div className="paper-items">
          <table>
            <thead><tr>{!hojja && <th>{texturin ? 'NO.' : ''}</th>}<th>{policy.labels.description}</th>{hollawall ? <>{quantityHead}{priceHead}</> : <>{priceHead}{quantityHead}</>}<th>{policy.labels.line_total}</th></tr></thead>
            <tbody>
              {totals.lines.map((line, index) => {
                const former = Boolean(line.original_price) && line.original_price !== line.unit_price ? line.original_price! : 0
                const quantity = !simple && <td>{lineQuantity(line, template)}</td>
                const price = !simple && !hojja && <td>{former > 0 && <del>{money(former)}</del>}{money(line.unit_price)}</td>
                return <tr key={line.id}>
                  {!hojja && <td>{index + 1}{hollawall && '.'}</td>}
                  <td>{line.description || '…'}{line.width && line.height && ` (${decimal(String(line.width))} x ${decimal(String(line.height))} ${line.dimension_unit ?? 'm'})`}{line.discount > 0 && <small className="is-discount">Diskon {decimal(line.discount_percent)}%</small>}</td>
                  {hollawall ? <>{quantity}{price}</> : <>{price}{quantity}</>}
                  <td>{hojja && former > 0 && <del>{money(former * (Number(line.display_quantity || line.quantity) || 1))}</del>}{money(line.total)}</td>
                </tr>
              })}
              {hojja && rows.map(([kind, label, value]) => <tr key={label} className={kind}><td colSpan={simple ? 1 : 2}>{label}</td><td>{money(value)}</td></tr>)}
            </tbody>
          </table>
          {document.project_image_url && <img className="paper-image" src={document.project_image_url} alt={`Project ${project.name}`} />}
        </div>
        <dl className="paper-totals">
          {!hojja && rows.map(([kind, label, value]) => <div key={label} className={kind}><dt>{label}</dt><dd>{money(value)}</dd></div>)}
          <div className="is-total"><dt>{bar[0]}{hojja && '\u00a0\u00a0 :'}</dt><dd>{money(bar[1])}</dd></div>
        </dl>
        {hollawall && <h3 className="paper-section">Payment Information</h3>}
        {hojja && <h3 className="paper-section">Payment Information :</h3>}
        {texturin && !offer && bank}
        {(terms.length > 0 || extra.length > 0) && <div className="paper-terms">
          {terms.map((term) => <p key={term}>{term}</p>)}
          {!texturin && bank}
          {extra.map((term, index) => <p key={`extra-${index}`} className="is-extra">{term}</p>)}
        </div>}
      </>}
      <div className="paper-sign">
        {texturin && offer && bank}
        {!receipt && client && <div><span>Disetujui</span><strong>{client}</strong></div>}
        {(!hojja || receipt || client || prepared) && <div className="paper-ours">
          {hollawall ? <><span>Best regards and thankyou,</span><img src={hollawallSignoff} alt="Hollawall Mural Studio" /></>
            : texturin ? <img src={texturinSignoff} alt="Thank you" /> : <><span>Hormat kami</span>{!prepared && <strong>HOJJA ArtHouse</strong>}</>}
          {prepared && <strong>{prepared}</strong>}
        </div>}
      </div>
    </div>
    {hollawall && !receipt && <p className="paper-footnote">{policy.terms.footnote}</p>}
  </article></div>
}
