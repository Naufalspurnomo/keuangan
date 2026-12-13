import { Download, X } from 'lucide-react'
import { useRef } from 'react'
import { QRCodeSVG } from 'qrcode.react'

import { useModalDialog } from './CanonicalDebtForms'

export default function ProjectPresensiQrDialog({ projectName, projectId, onClose }: {
  projectName: string
  projectId: string
  onClose: () => void
}) {
  const qrRef = useRef<SVGSVGElement>(null)
  const dialog = useModalDialog(onClose)
  const attendanceUrl = new URL('/absen/presensi/', window.location.origin)
  attendanceUrl.searchParams.set('project_id', projectId)

  const downloadQr = () => {
    if (!qrRef.current) return
    const svg = qrRef.current.cloneNode(true) as SVGSVGElement
    svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
    const file = new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml;charset=utf-8' })
    const href = URL.createObjectURL(file)
    const link = document.createElement('a')
    const name = projectName.toLocaleLowerCase('id-ID').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project'
    link.href = href
    link.download = `qr-presensi-${name}.svg`
    document.body.append(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(href)
  }

  return <div className="modal-backdrop" role="presentation"><section ref={dialog.dialogRef} onKeyDown={dialog.onKeyDown} className="modal-card project-presensi-qr-dialog" role="dialog" aria-modal="true" aria-labelledby="project-presensi-qr-title" tabIndex={-1}>
    <header><div><p className="eyebrow">Presensi lapangan</p><h2 id="project-presensi-qr-title">QR Presensi Project</h2></div><button type="button" className="icon-button" aria-label="Tutup QR Presensi" autoFocus onClick={onClose}><X size={19} /></button></header>
    <div className="project-presensi-qr-content">
      <div className="project-presensi-qr-image"><QRCodeSVG ref={qrRef} value={attendanceUrl.toString()} size={240} level="Q" includeMargin title={`QR presensi ${projectName}`} /></div>
      <div className="project-presensi-qr-copy"><strong>{projectName}</strong><p>Pegawai scan QR ini untuk memilih Project. Login, selfie, dan lokasi tetap diperlukan.</p><code>{attendanceUrl.toString()}</code></div>
    </div>
    <footer className="project-presensi-qr-actions"><button type="button" className="secondary-button" onClick={downloadQr}><Download size={15} /> Unduh QR</button><button type="button" className="primary-button" onClick={onClose}>Selesai</button></footer>
  </section></div>
}
