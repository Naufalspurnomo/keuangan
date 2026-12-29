import ModalLayer from './ModalLayer'
import { Download, X } from 'lucide-react'
import { useRef } from 'react'
import { QRCodeCanvas } from 'qrcode.react'

import { useModalDialog } from './CanonicalDebtForms'
import { useNotification } from './Notifications'

// Without a projectId this is the office QR.
export default function ProjectPresensiQrDialog({ projectName, projectId, onClose }: {
  projectName: string
  projectId?: string
  onClose: () => void
}) {
  const qrRef = useRef<HTMLCanvasElement>(null)
  const dialog = useModalDialog(onClose)
  const notify = useNotification()
  const attendanceUrl = new URL('/presensi/', window.location.origin)
  if (projectId) attendanceUrl.searchParams.set('project_id', projectId)
  else attendanceUrl.searchParams.set('destination', 'office')

  const downloadQr = () => {
    let href: string
    try {
      if (!qrRef.current) throw new Error('QR sedang disiapkan')
      href = qrRef.current.toDataURL('image/png')
    } catch {
      notify('QR belum bisa diunduh. Coba lagi.', 'error')
      return
    }
    const link = document.createElement('a')
    const name = projectName.toLocaleLowerCase('id-ID').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project'
    link.href = href
    link.download = `qr-presensi-${name}.png`
    document.body.append(link)
    link.click()
    link.remove()
    notify('QR presensi diunduh.', 'success')
  }

  return <ModalLayer><section ref={dialog.dialogRef} onKeyDown={dialog.onKeyDown} className="modal-card project-presensi-qr-dialog" role="dialog" aria-modal="true" aria-labelledby="project-presensi-qr-title" tabIndex={-1}>
    <header><div><p className="eyebrow">{projectId ? 'Presensi lapangan' : 'Presensi'}</p><h2 id="project-presensi-qr-title">{projectId ? 'QR Presensi Project' : 'QR Presensi Kantor'}</h2></div><button type="button" className="icon-button" aria-label="Tutup QR Presensi" autoFocus onClick={onClose}><X size={19} /></button></header>
    <div className="project-presensi-qr-content">
      <div className="project-presensi-qr-image"><QRCodeCanvas ref={qrRef} value={attendanceUrl.toString()} style={{ width: '100%', maxWidth: 240, height: 'auto' }} size={1024} level="Q" marginSize={4} role="img" aria-label={`QR presensi ${projectName}`} /></div>
      <div className="project-presensi-qr-copy"><strong>{projectName}</strong><p>{projectId ? 'Pegawai scan QR ini saat sampai di lokasi' : 'Tempel di kantor. Pegawai scan saat datang dan pulang'}, lalu login, selfie, dan kirim lokasi.</p><code>{attendanceUrl.toString()}</code></div>
    </div>
    <footer className="project-presensi-qr-actions"><button type="button" className="secondary-button" onClick={downloadQr}><Download size={15} /> Unduh QR</button><button type="button" className="primary-button" onClick={onClose}>Selesai</button></footer>
  </section></ModalLayer>
}
