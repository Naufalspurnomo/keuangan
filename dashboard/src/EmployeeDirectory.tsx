import { useEffect, useState, type FormEvent } from 'react'
import { Plus, RefreshCw } from 'lucide-react'
import { Modal } from './FinanceForms'

type Employee = { id: string; name: string; code: string; active: boolean; revision: string }
type Directory = { employees: Employee[]; csrf: string }
type Dialog = { action: 'create' } | { action: 'disable' | 'enable' | 'reset_pin'; row: Employee }
const titles = { create: 'Tambah karyawan', disable: 'Nonaktifkan karyawan?', enable: 'Aktifkan kembali?', reset_pin: 'Ganti PIN' }
const labels = { create: 'Simpan karyawan', disable: 'Nonaktifkan', enable: 'Aktifkan kembali', reset_pin: 'Simpan PIN' }
const result = { create: 'Akun berhasil dibuat.', disable: 'Akun dinonaktifkan.', enable: 'Akun aktif kembali.', reset_pin: 'PIN berhasil diganti.' }

async function directoryRequest(options: RequestInit): Promise<Directory> {
  const res = await fetch('/admin/api/presensi-employees.php', { credentials: 'same-origin', cache: 'no-store', ...options })
  const data = await res.json()
  if (!res.ok) throw new Error(data?.error?.message || 'Akses karyawan tidak tersedia.')
  if (data?.version !== 'presensi.employees.v1' || !Array.isArray(data.employees) || !data.csrf) {
    throw new Error('Muat ulang halaman untuk memeriksa sesi admin.')
  }
  return data
}

export default function EmployeeDirectory({ onShowHistory }: { onShowHistory?: (id: string, name: string) => void }) {
  const [directory, setDirectory] = useState<Directory | null>(null)
  const [reload, setReload] = useState(0)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    directoryRequest({ signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setDirectory(data)
    }).catch(reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error && !(reason instanceof TypeError || reason instanceof SyntaxError)
        ? reason.message : 'Daftar belum dapat dimuat. Coba lagi.')
    })
    return () => controller.abort()
  }, [reload])

  function change(next: Dialog | null) {
    setError('')
    setNotice('')
    setDialog(next)
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!directory || !dialog || busy) return
    const fields = new FormData(event.currentTarget)
    const action = dialog.action
    const pin = String(fields.get('pin') ?? '')
    if ((action === 'create' || action === 'reset_pin') && !/^[0-9]{6,12}$/.test(pin)) return setError('Gunakan PIN 6–12 angka.')
    if (pin && pin !== fields.get('confirm')) return setError('Kedua PIN harus sama.')
    const name = dialog.action === 'create' ? String(fields.get('name') ?? '').trim() : dialog.row.name
    const code = dialog.action === 'create' ? String(fields.get('code') ?? '').trim().toUpperCase() : dialog.row.code
    if (!name || new TextEncoder().encode(name).length > 100) return setError('Periksa nama karyawan. Batasnya 100 byte.')
    if (!/^[A-Z0-9][A-Z0-9-]{2,31}$/.test(code)) return setError('Gunakan 3–32 huruf, angka, atau tanda hubung. Awali dengan huruf atau angka.')
    const body = dialog.action === 'create' ? { action, name, code, pin } :
      { action, id: dialog.row.id, revision: dialog.row.revision, ...(action === 'reset_pin' ? { pin } : {}) }
    setBusy(true)
    setError('')
    try {
      const data = await directoryRequest({ method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': directory.csrf },
        body: JSON.stringify(body), signal: AbortSignal.timeout(30000) })
      setDirectory(data)
      if (action === 'create') setQuery('')
      if (action !== 'reset_pin') setFilter('all')
      change(null)
      setNotice(name + ' · ' + code + ' — ' + result[action])
    } catch (reason) {
      setError(reason instanceof Error && !(reason instanceof TypeError || reason instanceof SyntaxError || reason instanceof DOMException)
        ? reason.message : 'Hasil simpan belum diketahui. Tutup formulir dan muat ulang daftar sebelum mencoba lagi.')
    } finally { setBusy(false) }
  }

  const visible = (directory?.employees ?? []).filter(row => (filter === 'all' || row.active === (filter === 'active')) &&
    (row.name + ' ' + row.code).toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a,b) => a.name.localeCompare(b.name, 'id'))
  return <section className="employee-directory" aria-label="Daftar karyawan">
    <header>
      <h2>Karyawan</h2>
      <div className="employee-actions">
        <button className="secondary-button" aria-label="Muat ulang daftar karyawan" disabled={busy || (!directory && !error)}
          onClick={() => { change(null); setDirectory(null); setReload(n => n + 1) }}><RefreshCw size={16} /></button>
        <button className="primary-button" disabled={!directory || busy} onClick={() => change({ action: 'create' })}><Plus size={16} /> Tambah karyawan</button>
      </div>
    </header>
    {!directory && !error && <p role="status">Memuat karyawan…</p>}
    {!dialog && error && <p role="alert" className="form-error">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {directory && <>
      <div className="employee-tools">
        <input type="search" aria-label="Cari nama atau kode" placeholder="Cari nama atau kode" value={query} onChange={e => setQuery(e.target.value)} />
        <select aria-label="Status karyawan" value={filter} onChange={e => setFilter(e.target.value)}>
          <option value="all">Semua status</option><option value="active">Aktif</option><option value="inactive">Nonaktif</option>
        </select>
      </div>
      <div className="employee-line employee-labels" aria-hidden="true"><span>Nama dan kode</span><span>Status</span><span>Tindakan</span></div>
      {visible.map(row => <div className="employee-line" key={row.id}>
        <div><strong>{row.name}</strong><small>{row.code}</small></div>
        <span>{row.active ? 'Aktif' : 'Nonaktif'}</span>
        <div className="employee-actions">
          {onShowHistory && <button className="secondary-button" aria-label={'Lihat riwayat ' + row.name} onClick={() => onShowHistory(row.id, row.name)}>Riwayat</button>}
          {row.active && <button className="secondary-button" aria-label={'Ganti PIN ' + row.name} onClick={() => change({ action: 'reset_pin', row })}>Ganti PIN</button>}
          <button className="secondary-button" aria-label={(row.active ? 'Nonaktifkan ' : 'Aktifkan kembali ') + row.name}
            onClick={() => change({ action: row.active ? 'disable' : 'enable', row })}>{row.active ? 'Nonaktifkan' : 'Aktifkan kembali'}</button>
        </div>
      </div>)}
      {!visible.length && <p>Tidak ada karyawan yang cocok.</p>}
    </>}
    {dialog && <Modal title={titles[dialog.action]} busy={busy} onClose={() => change(null)}>
      <form onSubmit={save}>
        <div className="employee-fields">
          {dialog.action === 'create' ? <>
            <label>Nama karyawan<input name="name" required maxLength={100} autoComplete="off" /></label>
            <label>Kode pegawai<input name="code" placeholder="Contoh HW004" required maxLength={32} autoComplete="off" /></label>
          </> : <strong>{dialog.row.name} · {dialog.row.code}</strong>}
          {dialog.action === 'create' || dialog.action === 'reset_pin' ? <>
            <label>PIN baru<input name="pin" type="password" inputMode="numeric" required maxLength={12} autoComplete="new-password" /></label>
            <label>Ulangi PIN<input name="confirm" type="password" inputMode="numeric" required maxLength={12} autoComplete="new-password" /></label>
            <p>Gunakan 6–12 angka. Sampaikan kode dan PIN secara pribadi. PIN tidak dapat dilihat kembali.</p>
            {dialog.action === 'reset_pin' && <p>Karyawan harus masuk lagi di semua perangkat.</p>}
          </> : <p>{dialog.action === 'disable' ? 'Akses presensi langsung dihentikan. Riwayat dan check-in yang masih terbuka tetap tersimpan.' : 'Karyawan dapat masuk lagi dengan PIN terakhir.'}</p>}
          {error && <p role="alert" className="form-error">{error}</p>}
        </div>
        <footer><button type="button" disabled={busy} className="secondary-button" onClick={() => change(null)}>Batal</button>
          <button type="submit" disabled={busy} className="primary-button">{busy ? 'Menyimpan…' : labels[dialog.action]}</button></footer>
      </form>
    </Modal>}
  </section>
}
