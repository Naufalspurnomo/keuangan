import { useEffect, useState, type FormEvent } from 'react'
import { Plus } from 'lucide-react'
import RefreshButton from './RefreshButton'
import { Modal } from './FinanceForms'
import { useNotification } from './Notifications'

type Employee = { id: string; name: string; active: boolean; revision: string }
type Directory = { employees: Employee[]; csrf: string }
type Dialog = { action: 'create' } | { action: 'disable' | 'enable'; row: Employee }
const titles = { create: 'Tambah karyawan', disable: 'Nonaktifkan karyawan?', enable: 'Aktifkan lagi?' }
const labels = { create: 'Simpan karyawan', disable: 'Nonaktifkan', enable: 'Aktifkan lagi' }
const result = { create: 'Akun berhasil dibuat.', disable: 'Akun dinonaktifkan.', enable: 'Akun aktif lagi.' }

async function directoryRequest(options: RequestInit): Promise<Directory> {
  const res = await fetch('/admin/api/presensi-employees.php', { credentials: 'same-origin', cache: 'no-store', ...options })
  const data = await res.json()
  if (!res.ok) throw new Error(data?.error?.message || 'Data karyawan tidak bisa dibuka.')
  if (data?.version !== 'presensi.employees.v1' || !Array.isArray(data.employees) || !data.csrf) {
    throw new Error('Sesi admin belum terbaca. Muat ulang halaman.')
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
  const notify = useNotification()
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    directoryRequest({ signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setDirectory(data)
    }).catch(reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error && !(reason instanceof TypeError || reason instanceof SyntaxError)
        ? reason.message : 'Daftar belum bisa dimuat. Coba lagi.')
    })
    return () => controller.abort()
  }, [reload])

  function change(next: Dialog | null) {
    setError('')
    setDialog(next)
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!directory || !dialog || busy) return
    const fields = new FormData(event.currentTarget)
    const action = dialog.action
    const name = dialog.action === 'create' ? String(fields.get('name') ?? '').trim() : dialog.row.name
    if (!name || new TextEncoder().encode(name).length > 100) return setError('Nama belum sesuai, maksimal 100 karakter.')
    const body = dialog.action === 'create' ? { action, name } :
      { action, id: dialog.row.id, revision: dialog.row.revision }
    setBusy(true)
    setError('')
    try {
      const data = await directoryRequest({ method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': directory.csrf },
        body: JSON.stringify(body), signal: AbortSignal.timeout(30000) })
      setDirectory(data)
      if (action === 'create') setQuery('')
      setFilter('all')
      change(null)
      notify(name + ' — ' + result[action], 'success')
    } catch (reason) {
      setError(reason instanceof Error && !(reason instanceof TypeError || reason instanceof SyntaxError || reason instanceof DOMException)
        ? reason.message : 'Belum pasti tersimpan. Tutup form ini dan muat ulang daftar sebelum mencoba lagi.')
    } finally { setBusy(false) }
  }

  const visible = (directory?.employees ?? []).filter(row => (filter === 'all' || row.active === (filter === 'active')) &&
    row.name.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a,b) => a.name.localeCompare(b.name, 'id'))
  return <section className="employee-directory" aria-label="Daftar karyawan">
    <header>
      <h2>Karyawan</h2>
      <div className="employee-actions">
        <RefreshButton label="Muat ulang daftar karyawan" disabled={busy || (!directory && !error)}
          onClick={() => { change(null); setDirectory(null); setReload(n => n + 1) }} />
        <button className="primary-button" disabled={!directory || busy} onClick={() => change({ action: 'create' })}><Plus size={16} /> Tambah karyawan</button>
      </div>
    </header>
    {!directory && !error && <p role="status">Memuat karyawan…</p>}
    {!dialog && error && <p role="alert" className="form-error">{error}</p>}
    {directory && <>
      <div className="employee-tools">
        <input type="search" aria-label="Cari nama karyawan" placeholder="Cari nama karyawan" value={query} onChange={e => setQuery(e.target.value)} />
        <select aria-label="Status karyawan" value={filter} onChange={e => setFilter(e.target.value)}>
          <option value="all">Semua status</option><option value="active">Aktif</option><option value="inactive">Nonaktif</option>
        </select>
      </div>
      <div className="employee-line employee-labels" aria-hidden="true"><span>Nama karyawan</span><span>Status</span><span>Tindakan</span></div>
      {visible.map(row => <div className="employee-line" key={row.id}>
        <div><strong>{row.name}</strong></div>
        <span>{row.active ? 'Aktif' : 'Nonaktif'}</span>
        <div className="employee-actions">
          {onShowHistory && <button className="secondary-button" aria-label={'Lihat riwayat ' + row.name} onClick={() => onShowHistory(row.id, row.name)}>Riwayat</button>}
          <button className="secondary-button" aria-label={(row.active ? 'Nonaktifkan ' : 'Aktifkan lagi ') + row.name}
            onClick={() => change({ action: row.active ? 'disable' : 'enable', row })}>{row.active ? 'Nonaktifkan' : 'Aktifkan lagi'}</button>
        </div>
      </div>)}
      {!visible.length && <p>Tidak ada karyawan yang cocok.</p>}
    </>}
    {dialog && <Modal title={titles[dialog.action]} busy={busy} onClose={() => change(null)}>
      <form onSubmit={save}>
        <div className="employee-fields">
          {dialog.action === 'create' ? <>
            <label>Nama karyawan<input name="name" required maxLength={100} autoComplete="off" /></label>
          </> : <strong>{dialog.row.name}</strong>}
          {dialog.action === 'create'
            ? <p>Nama ini dipakai karyawan untuk masuk Presensi. Tidak boleh sama dengan yang lain.</p>
            : <p>{dialog.action === 'disable' ? 'Karyawan tidak bisa presensi lagi. Riwayatnya tetap tersimpan.' : 'Karyawan bisa presensi lagi dengan nama ini.'}</p>}
          {error && <p role="alert" className="form-error">{error}</p>}
        </div>
        <footer><button type="button" disabled={busy} className="secondary-button" onClick={() => change(null)}>Batal</button>
          <button type="submit" disabled={busy} className="primary-button">{busy ? 'Menyimpan…' : labels[dialog.action]}</button></footer>
      </form>
    </Modal>}
  </section>
}
