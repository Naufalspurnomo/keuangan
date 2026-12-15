import type { ProjectEvidenceApi, ProjectTransactionEvidence } from './projectEvidenceApi'

type LocalEvidence = ProjectTransactionEvidence & { file: Blob }
const DB_NAME = 'hollawall-finance-local-evidence-v1'

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => request.result.createObjectStore('evidence', { keyPath: 'id' })
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Penyimpanan bukti lokal tidak tersedia.'))
  })
}

async function run<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDatabase()
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('evidence', mode)
      const request = operation(tx.objectStore('evidence'))
      tx.oncomplete = () => resolve(request.result)
      tx.onerror = () => reject(tx.error ?? new Error('Bukti lokal tidak dapat disimpan.'))
      tx.onabort = () => reject(tx.error ?? new Error('Penyimpanan bukti lokal dibatalkan.'))
    })
  } finally { db.close() }
}

export function createLocalProjectEvidenceApi(): ProjectEvidenceApi {
  return {
    async list(projectId) {
      const rows = await run<LocalEvidence[]>('readonly', (store) => store.getAll())
      const active = new Map<string, LocalEvidence>()
      rows
        .filter((row) => row.project_id === projectId)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .forEach((row) => { if (!active.has(row.ledger_source_key)) active.set(row.ledger_source_key, row) })
      return [...active.values()]
    },
    async upload(projectId, ledgerSourceKey, file) {
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size < 1 || file.size > 5 * 1024 * 1024) throw new Error('Bukti wajib JPEG, PNG, atau WebP maksimal 5 MiB.')
      const current = await this.list(projectId)
      if (current.some((row) => row.ledger_source_key === ledgerSourceKey)) throw new Error('Transaksi ini sudah memiliki bukti. Buka Edit transaksi untuk menggantinya.')
      const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
      const row: LocalEvidence = {
        id: crypto.randomUUID(), project_id: projectId, ledger_source_key: ledgerSourceKey,
        mime_type: file.type as ProjectTransactionEvidence['mime_type'], byte_size: file.size,
        sha256: Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join(''),
        original_name: file.name, review_status: 'pending', review_note: null, reviewed_at: null,
        created_at: new Date().toISOString(), lock_version: 1, file,
      }
      await run('readwrite', (store) => store.put(row))
      return row
    },
    async review(evidence, status, note) {
      const current = await run<LocalEvidence | undefined>('readonly', (store) => store.get(evidence.id))
      if (!current) throw new Error('Bukti lokal tidak ditemukan.')
      if (current.lock_version !== evidence.lock_version) throw new Error('Bukti telah berubah. Muat ulang sebelum meninjau.')
      const updated: LocalEvidence = { ...current, review_status: status, review_note: note, reviewed_at: new Date().toISOString(), lock_version: current.lock_version + 1 }
      await run('readwrite', (store) => store.put(updated))
      return updated
    },
    async replace(evidence, file, reason) {
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size < 1 || file.size > 5 * 1024 * 1024) throw new Error('Bukti wajib JPEG, PNG, atau WebP maksimal 5 MiB.')
      if (!reason.trim() || reason.trim().length > 1000) throw new Error('Alasan perubahan bukti wajib diisi.')
      const current = await run<LocalEvidence | undefined>('readonly', (store) => store.get(evidence.id))
      if (!current) throw new Error('Bukti lokal tidak ditemukan.')
      if (current.lock_version !== evidence.lock_version) throw new Error('Bukti telah berubah. Muat ulang sebelum menggantinya.')
      const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
      const replacement: LocalEvidence = {
        id: crypto.randomUUID(), project_id: current.project_id, ledger_source_key: current.ledger_source_key,
        mime_type: file.type as ProjectTransactionEvidence['mime_type'], byte_size: file.size,
        sha256: Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join(''),
        original_name: file.name, review_status: 'pending', review_note: null, reviewed_at: null,
        created_at: new Date().toISOString(), lock_version: 1, file,
      }
      await run('readwrite', (store) => { store.delete(current.id); return store.put(replacement) })
      return replacement
    },
    async remove(evidence, reason) {
      if (!reason.trim() || reason.trim().length > 1000) throw new Error('Alasan penghapusan bukti wajib diisi.')
      const current = await run<LocalEvidence | undefined>('readonly', (store) => store.get(evidence.id))
      if (!current) throw new Error('Bukti lokal tidak ditemukan.')
      if (current.lock_version !== evidence.lock_version) throw new Error('Bukti telah berubah. Muat ulang sebelum menghapusnya.')
      await run('readwrite', (store) => store.delete(evidence.id))
    },
    async download(evidenceId) {
      const row = await run<LocalEvidence | undefined>('readonly', (store) => store.get(evidenceId))
      if (!row) throw new Error('Bukti lokal tidak ditemukan.')
      return row.file
    },
  }
}
