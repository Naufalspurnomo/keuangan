import hojjaMaster from './assets/hojja-master.png'
import hollawallMaster from './assets/hollawall-master.png'
import texturinBaliMaster from './assets/texturin-bali-master.png'
import texturinSignoff from './assets/texturin-evanvun-signoff.png'
import texturinSurabayaMaster from './assets/texturin-surabaya-master.png'
import { amountWords } from './commercialFlow'
import { commercialPolicy, type TemplateKey } from './commercialDocumentPolicy'
import { previewTotals, projectTemplateKey } from './commercialDocumentViewModel'
import {
  documentTypeLabel,
  type CalculatedDocumentLine,
  type ProjectDocumentDraft,
  type ProjectDocumentRecord,
  type ProjectRecord,
} from './projectDocuments'

const MONEY = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 })
const DATE = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
const MASTER: Record<TemplateKey, string> = {
  hollawall: hollawallMaster,
  hojja: hojjaMaster,
  texturin: texturinSurabayaMaster,
  'texturin-surabaya': texturinSurabayaMaster,
  'texturin-bali': texturinBaliMaster,
}
const SIGNED_BY: Record<TemplateKey, string> = {
  hollawall: 'Hollawall', hojja: 'HOJJA Arthouse', texturin: 'Texturin', 'texturin-surabaya': 'Texturin Surabaya', 'texturin-bali': 'Texturin Bali',
}
const WATERMARK: Record<string, string> = { draft: 'DRAF', void: 'BATAL', superseded: 'DIGANTI' }

const money = (value: number) => `${value < 0 ? '-' : ''}Rp\u00a0${MONEY.format(Math.abs(value))}`
const decimal = (value: string) => (/^\d+\.\d+$/.test(value) ? value.replace(/0+$/, '').replace(/\.$/, '') : value).replace('.', ',')

function dateLabel(value: string | null) {
  if (!value) return '—'
  const parsed = new Date(`${value}T00:00:00Z`)
  return Number.isNaN(parsed.getTime()) ? value : DATE.format(parsed)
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

interface PreviewProps {
  project: ProjectRecord
  document: ProjectDocumentDraft | ProjectDocumentRecord
  title?: string
  invoiceNumber?: string
  /** For a quotation, which has its own statuses. */
  status?: ProjectDocumentRecord['status']
}

/** The same sheet the PDF prints. It grows with its content instead of scrolling inside the page. */
export default function ProjectDocumentPreview({ project, document, title, invoiceNumber, status: shownStatus }: PreviewProps) {
  const template = projectTemplateKey(project, document.template_key)
  const policy = commercialPolicy(template)
  const heading = title ?? documentTypeLabel(document.type)
  const totals = previewTotals(document, template)
  const status = shownStatus ?? ('status' in document ? document.status : 'draft')
  const receipt = document.type === 'receipt'
  const offer = document.type === 'sales_order'
  const texturin = template.startsWith('texturin')
  const agreed = Number(document.deposit_percent)
  const deposit = Number.isFinite(agreed) && agreed > 0 && agreed < 100 ? agreed : policy.default_deposit_percent
  const company = project.client_company.trim()
  const person = project.client_name.trim()
  // A payment instalment is one sum of money: quantity and price only repeat it.
  const simple = document.type === 'invoice' && totals.lines.every((line) => Number(line.quantity) === 1 && !line.discount)
  const area = totals.lines.length > 0 && totals.lines.every((line) => line.unit === 'm²' || line.unit === 'm2')
  const terms = [
    ...(offer ? policy.default_terms ?? [] : []).map((term) => term.replace(/signature fee sebesar \d+(?:[.,]\d+)?%/i, `signature fee sebesar ${deposit}%`)),
    document.payment_terms.trim(),
    document.notes.trim(),
    offer && template === 'hollawall' ? 'Revisi di luar lingkup yang disepakati dapat dikenakan biaya tambahan.' : '',
  ].filter(Boolean)
  const facts: Array<[string, string]> = [
    ['No.', ('number' in document && document.number) || 'Draf'],
    ['Tanggal', dateLabel(document.issue_date)],
  ]
  if (document.type === 'invoice' && document.due_date) facts.push(['Jatuh tempo', dateLabel(document.due_date)])
  if (offer && document.valid_until) facts.push(['Berlaku sampai', dateLabel(document.valid_until)])
  const words = totals.total > 0 ? `${amountWords(totals.total)} rupiah` : ''
  const paidOn = [...new Set(document.allocations.map((item) => item.transaction_date).filter(Boolean))] as string[]

  return <div className="paper-frame"><article className="paper brand-document" data-template={template} data-page-size={policy.page_size} aria-label={`Pratinjau ${heading}`}>
    <img className="commercial-template-master paper-art-top" src={MASTER[template]} alt="" draggable={false} />
    {!texturin && <img className="paper-art-bottom" src={MASTER[template]} alt="" draggable={false} />}
    {WATERMARK[status] && <span className="paper-watermark" aria-hidden="true">{WATERMARK[status]}</span>}
    <div className="paper-body">
      <header className="paper-head">
        <h2>{heading}</h2>
        <dl>{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      </header>
      {receipt ? <>
        <div className="paper-amount"><strong>{money(totals.total)}</strong>{words && <span>{words[0].toUpperCase() + words.slice(1)}</span>}</div>
        <dl className="paper-facts">
          <div><dt>Diterima dari</dt><dd>{payer(project) || 'Klien'}</dd></div>
          <div><dt>Untuk pembayaran</dt><dd>{invoiceNumber && <>Invoice {invoiceNumber}<br /></>}Project {project.name}</dd></div>
          {paidOn.length > 0 && <div><dt>Tanggal bayar</dt><dd>{paidOn.map(dateLabel).join(', ')}</dd></div>}
          {document.notes.trim() && <div><dt>Catatan</dt><dd>{document.notes.trim()}</dd></div>}
        </dl>
      </> : <>
        <div className="paper-parties">
          <div><span>Kepada</span><strong>{company || person}</strong>{company && person && company.toLowerCase() !== person.toLowerCase() && <p>{person}</p>}{project.client_address.trim() && <p>{project.client_address}</p>}{project.client_contact.trim() && <p>{project.client_contact}</p>}</div>
          <div><span>Project</span><strong>{project.name}</strong></div>
        </div>
        <table>
          <thead><tr><th>{template === 'hollawall' ? '' : 'No.'}</th><th>Deskripsi</th>{!simple && <><th>{area ? 'Luas' : 'Qty'}</th><th>{area ? 'Harga/m²' : 'Harga'}</th></>}<th>Jumlah</th></tr></thead>
          <tbody>{totals.lines.map((line, index) => <tr key={line.id}>
            <td>{index + 1}</td>
            <td>{line.description || '…'}{line.width && line.height && <small>{decimal(String(line.width))} × {decimal(String(line.height))} {line.dimension_unit ?? 'm'}</small>}{line.discount > 0 && <small className="is-discount">Diskon {decimal(line.discount_percent)}%</small>}</td>
            {!simple && <><td>{lineQuantity(line, template)}</td><td>{Boolean(line.original_price) && line.original_price !== line.unit_price && <del>{money(line.original_price!)}</del>}{money(line.unit_price)}</td></>}
            <td>{money(line.total)}</td>
          </tr>)}</tbody>
        </table>
        {document.project_image_url && <img className="paper-image" src={document.project_image_url} alt={`Project ${project.name}`} />}
        <dl className="paper-totals">
          {(totals.document_discount > 0 || totals.tax > 0) && <div><dt>Subtotal</dt><dd>{money(totals.subtotal)}</dd></div>}
          {totals.document_discount > 0 && <div className="is-discount"><dt>Diskon</dt><dd>{money(-totals.document_discount)}</dd></div>}
          {totals.tax > 0 && <div><dt>Pajak {decimal(document.tax_percent)}%</dt><dd>{money(totals.tax)}</dd></div>}
          <div className="is-total"><dt>Total</dt><dd>{money(totals.total)}</dd></div>
          {offer && <div className="is-deposit"><dt>{policy.labels.deposit} {deposit}%</dt><dd>{money(Math.round(totals.total * deposit / 100))}</dd></div>}
        </dl>
        {terms.length > 0 && <div className="paper-terms">{terms.map((term, index) => <p key={index}>{term}</p>)}</div>}
      </>}
      <div className="paper-sign">
        {!receipt && document.client_signatory.trim() && <div><span>Disetujui</span><strong>{document.client_signatory}</strong></div>}
        <div>{texturin && !receipt ? <img src={texturinSignoff} alt="" /> : <span>{receipt ? 'Penerima' : 'Hormat kami'}</span>}{document.prepared_by.trim() && <strong>{document.prepared_by}</strong>}{document.prepared_by.trim() ? <span>{SIGNED_BY[template]}</span> : <strong>{SIGNED_BY[template]}</strong>}</div>
      </div>
    </div>
  </article></div>
}
