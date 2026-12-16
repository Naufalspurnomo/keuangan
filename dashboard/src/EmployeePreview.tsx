import { useState, type FormEvent } from 'react'
import { Plus } from 'lucide-react'
import { Modal } from './FinanceForms'

// UI prototype only. Never read credentials or infer an account from attendance history.
type Employee = { name: string; active: boolean }
const key = 'holla.demo.employee-directory'
const examples: Employee[] = [
  { name: 'Ari Pradana', active: true },
  { name: 'Dina Larasati', active: true },
  { name: 'Bima Utama', active: false },
]

function initialRows(): Employee[] {
  try {
    const data = JSON.parse(sessionStorage.getItem(key) || 'null')
    if (Array.isArray(data) && data.every(row => typeof row?.name === 'string' && typeof row.active === 'boolean')) return data
  } catch { /* Session storage can be unavailable. */ }
  return examples
}

export default function EmployeePreview() {
  const [rows, setRows] = useState(initialRows)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const [dialog, setDialog] = useState<Employee | 'add' | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const visible = rows.filter(row => (filter === 'all' || row.active === (filter === 'active')) &&
    row.name.toLowerCase().includes(query.trim().toLowerCase()))
  const change = (next: typeof dialog) => { setError(''); setDialog(next) }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!dialog) return
    let next: Employee[]
    let message: string
    if (dialog === 'add') {
      const fields = new FormData(event.currentTarget)
      const name = String(fields.get('name') ?? '').trim().replace(/\s+/g, ' ')
      if (!name || new TextEncoder().encode(name).length > 100) return setError('Isi nama yang valid, maksimal 100 byte.')
      if (rows.some(row => row.name.toLocaleLowerCase('id-ID') === name.toLocaleLowerCase('id-ID'))) {
        return setError('Nama sudah terdaftar. Periksa juga daftar nonaktif.')
      }
      next = [{ name, active: true }, ...rows]
      message = name + ' ditambahkan ke demo.'
      setQuery('')
      setFilter('all')
    } else {
      next = rows.map(row => row.name === dialog.name ? { ...row, active: !row.active } : row)
      message = dialog.name + (dialog.active ? ' dinonaktifkan' : ' diaktifkan kembali') + ' di demo.'
    }
    try { sessionStorage.setItem(key, JSON.stringify(next)) }
    catch { message += ' Perubahan hilang saat halaman ditutup.' }
    setRows(next)
    setNotice(message)
    change(null)
  }

  return <section className="employee-directory" aria-label="Daftar karyawan">
    <header>
      <div><h2>Karyawan</h2><p>Simulasi di tab ini. Gunakan data contoh. Login dan riwayat presensi asli tidak berubah.</p></div>
      <button className="primary-button" onClick={() => change('add')}><Plus size={16} /> Tambah karyawan</button>
    </header>
    <div className="employee-tools">
      <input type="search" aria-label="Cari nama karyawan" placeholder="Cari nama karyawan" value={query} onChange={e => setQuery(e.target.value)} />
      <select aria-label="Status karyawan" value={filter} onChange={e => setFilter(e.target.value)}>
        <option value="all">Semua status</option><option value="active">Aktif</option><option value="inactive">Nonaktif</option>
      </select>
    </div>
    {notice && <p role="status">{notice}</p>}
    <div className="employee-line employee-labels" aria-hidden="true"><span>Nama karyawan</span><span>Status</span><span>Tindakan</span></div>
    {visible.map(row => <div className="employee-line" key={row.name}>
      <div><strong>{row.name}</strong></div>
      <span>{row.active ? 'Aktif' : 'Nonaktif'}</span>
      <button className="secondary-button" aria-label={(row.active ? 'Nonaktifkan ' : 'Aktifkan kembali ') + row.name} onClick={() => change(row)}>
        {row.active ? 'Nonaktifkan' : 'Aktifkan kembali'}
      </button>
    </div>)}
    {!visible.length && <p className="project-detail-empty">Tidak ada karyawan yang cocok.</p>}
    {dialog && <Modal title={dialog === 'add' ? 'Tambah karyawan' : dialog.active ? 'Nonaktifkan karyawan?' : 'Aktifkan kembali?'} onClose={() => change(null)}>
      <form onSubmit={save}>
        {dialog === 'add' ? <div className="employee-fields">
          <label>Nama karyawan<input name="name" required maxLength={100} autoComplete="off" /></label>
          <p>Demo hanya menyimpan nama selama tab ini terbuka. Akses login asli tidak berubah.</p>
        </div> : <p className="employee-confirm"><strong>{dialog.name}</strong>
          {dialog.active ? ' akan dipindahkan ke daftar nonaktif.' : ' akan kembali ke daftar aktif.'} Riwayat tetap tersedia. Perubahan hanya berlaku di demo.</p>}
        {error && <p role="alert" className="form-error">{error}</p>}
        <footer><button type="button" className="secondary-button" onClick={() => change(null)}>Batal</button>
          <button className="primary-button">{dialog === 'add' ? 'Simpan di demo' : dialog.active ? 'Nonaktifkan' : 'Aktifkan kembali'}</button></footer>
      </form>
    </Modal>}
  </section>
}
