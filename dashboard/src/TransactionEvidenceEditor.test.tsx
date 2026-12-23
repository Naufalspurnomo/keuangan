import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { NotificationProvider } from './Notifications'
import TransactionEvidenceEditor from './TransactionEvidenceEditor'
import { seedFinanceWorkspace } from './financeWorkspace'
import { projectTransactionEvidenceKey, type ProjectEvidenceApi } from './projectEvidenceApi'
import type { ProjectDocumentSession } from './projectDocumentApi'
vi.mock('./evidenceImage', () => ({ compressEvidenceImage: vi.fn(async (file: File) => file) }))
afterEach(() => { cleanup(); vi.restoreAllMocks() })
const row = seedFinanceWorkspace().transactions.find(value => value.project_id)!
const item = { id: 'photo-1', project_id: row.project_id!, ledger_source_key: projectTransactionEvidenceKey(row)!, original_name: 'nota.jpg', mime_type: 'image/jpeg', byte_size: 20, sha256: 'a'.repeat(64), created_at: '', lock_version: 0 }
const session = {} as ProjectDocumentSession
it('replaces the photo and reads back stored evidence', async () => {
  const api = { list: vi.fn(async () => [item]), replace: vi.fn(async () => item) } as unknown as ProjectEvidenceApi
  render(<TransactionEvidenceEditor row={row} api={api} session={session} />)
  fireEvent.change(await screen.findByLabelText('Ganti foto bukti'), { target: { files: [new File(['image'], 'new.jpg', { type: 'image/jpeg' })] } })
  await waitFor(() => expect(api.replace).toHaveBeenCalledTimes(1))
  await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2))
})
it('deletes stored evidence and reads back absence', async () => {
  const api = { list: vi.fn().mockResolvedValueOnce([item]).mockResolvedValue([]), remove: vi.fn(async () => undefined) } as unknown as ProjectEvidenceApi
  render(<TransactionEvidenceEditor row={row} api={api} session={session} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Hapus foto bukti' }))
  expect(api.remove).not.toHaveBeenCalled()
  fireEvent.click(within(screen.getByRole('alertdialog', { name: 'Hapus foto bukti?' })).getByRole('button', { name: 'Hapus foto' }))
  expect(await screen.findByText('Belum ada foto.')).toBeInTheDocument()
  expect(api.remove).toHaveBeenCalledTimes(1)
  expect(api.list).toHaveBeenCalledTimes(2)
})
it('keeps the photo controls usable after a failed upload', async () => {
  const api = { list: vi.fn(async () => [item]), replace: vi.fn(async () => { throw new Error('Unggahan terputus.') }) } as unknown as ProjectEvidenceApi
  render(<NotificationProvider><TransactionEvidenceEditor row={row} api={api} session={session} /></NotificationProvider>)
  fireEvent.change(await screen.findByLabelText('Ganti foto bukti'), { target: { files: [new File(['image'], 'new.jpg', { type: 'image/jpeg' })] } })
  expect(await screen.findByRole('alert')).toHaveTextContent('Unggahan terputus.')
  expect(screen.getByLabelText('Ganti foto bukti')).toBeInTheDocument()
})
