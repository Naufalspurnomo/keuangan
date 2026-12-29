import ModalLayer from './ModalLayer'
import { Download, FileDown, X } from 'lucide-react'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { QRCodeCanvas } from 'qrcode.react'

import { useModalDialog } from './CanonicalDebtForms'
import { useNotification } from './Notifications'
import { drawPresensiPoster, posterBrand, POSTER_QR_COLOR } from './presensiPoster'

interface PosterProps {
  projectName: string
  projectId?: string
  company?: string
  url: string
  posterRef: RefObject<HTMLCanvasElement>
  onReady: (ready: boolean) => void
}

// A component of its own: its effect runs after the QR code and the poster canvas are on the page.
function PosterPreview({ projectName, projectId, company, url, posterRef, onReady }: PosterProps) {
  const qrRef = useRef<HTMLCanvasElement>(null)
  const [failed, setFailed] = useState(false)
  const brand = projectId ? posterBrand(company) : 'holla'

  useEffect(() => {
    let current = true
    const poster = posterRef.current
    const qr = qrRef.current
    if (!poster || !qr) return
    onReady(false)
    drawPresensiPoster(poster, qr, { company, projectName: projectId ? projectName : undefined })
      .then(() => { if (current) { setFailed(false); onReady(true) } })
      .catch(() => { if (current) setFailed(true) })
    return () => { current = false }
  }, [company, projectId, projectName, url, posterRef, onReady])

  return <>
    <div hidden><QRCodeCanvas ref={qrRef} value={url} size={1024} level="Q" marginSize={2} fgColor={POSTER_QR_COLOR[brand]} /></div>
    <canvas ref={posterRef} className="presensi-poster" data-brand={brand} width={794} height={1123} role="img" aria-label={`Poster QR presensi ${projectName}`} />
    {failed && <p role="alert">Poster belum bisa dibuat. Tutup lalu buka lagi.</p>}
  </>
}

// Without a projectId this is the office QR.
export default function ProjectPresensiQrDialog({ projectName, projectId, company, onClose }: {
  projectName: string
  projectId?: string
  company?: string
  onClose: () => void
}) {
  const posterRef = useRef<HTMLCanvasElement>(null)
  const [ready, setReady] = useState(false)
  const dialog = useModalDialog(onClose)
  const notify = useNotification()
  const attendanceUrl = new URL('/presensi/', window.location.origin)
  if (projectId) attendanceUrl.searchParams.set('project_id', projectId)
  else attendanceUrl.searchParams.set('destination', 'office')
  const fileName = `qr-presensi-${projectName.toLocaleLowerCase('id-ID').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project'}`

  const posterImage = (type: 'image/png' | 'image/jpeg') => {
    if (!ready || !posterRef.current) throw new Error('Poster sedang disiapkan')
    return posterRef.current.toDataURL(type, 0.95)
  }

  const downloadImage = () => {
    try {
      const link = document.createElement('a')
      link.href = posterImage('image/png')
      link.download = `${fileName}.png`
      document.body.append(link)
      link.click()
      link.remove()
      notify('Poster diunduh.', 'success')
    } catch {
      notify('Poster belum bisa diunduh. Coba lagi.', 'error')
    }
  }

  const downloadPdf = async () => {
    try {
      const image = posterImage('image/jpeg')
      const { jsPDF } = await import('jspdf')
      const pdf = new jsPDF({ unit: 'mm', format: 'a4' })
      pdf.addImage(image, 'JPEG', 0, 0, 210, 297)
      pdf.save(`${fileName}.pdf`)
      notify('Poster diunduh.', 'success')
    } catch {
      notify('Poster belum bisa diunduh. Coba lagi.', 'error')
    }
  }

  return <ModalLayer><section ref={dialog.dialogRef} onKeyDown={dialog.onKeyDown} className="modal-card project-presensi-qr-dialog" role="dialog" aria-modal="true" aria-labelledby="project-presensi-qr-title" tabIndex={-1}>
    <header><div><p className="eyebrow">{projectId ? 'Presensi lapangan' : 'Presensi'}</p><h2 id="project-presensi-qr-title">{projectId ? 'QR Presensi Project' : 'QR Presensi Kantor'}</h2></div><button type="button" className="icon-button" aria-label="Tutup QR Presensi" autoFocus onClick={onClose}><X size={19} /></button></header>
    <div className="project-presensi-qr-content">
      <PosterPreview projectName={projectName} projectId={projectId} company={company} url={attendanceUrl.toString()} posterRef={posterRef} onReady={setReady} />
      <code>{attendanceUrl.toString()}</code>
    </div>
    <footer className="project-presensi-qr-actions"><button type="button" className="secondary-button" onClick={downloadImage} disabled={!ready}><Download size={15} /> Unduh gambar</button><button type="button" className="primary-button" onClick={() => { void downloadPdf() }} disabled={!ready}><FileDown size={15} /> Unduh PDF</button></footer>
  </section></ModalLayer>
}
