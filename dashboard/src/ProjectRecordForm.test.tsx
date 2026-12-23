import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import ProjectRecordForm from './ProjectRecordForm'
import { createEmptyProjectDraft, type ProjectRecord } from './projectDocuments'

afterEach(cleanup)

describe('ProjectRecordForm', () => {
  it('edits the demo referral while preserving historical client company data', async () => {
    const project = {
      ...createEmptyProjectDraft('2026-10-01'), id: 'local-project', name: 'Project lama',
      client_name: 'Klien lama', client_company: 'PT Lama', referral_name: 'Pak Adit',
      wallet: 'CV HB(101)', company: 'HOLLA', issuer_key: 'hollawall', lock_version: 1,
      archived_at: null, created_at: '2026-10-01', updated_at: '2026-10-01',
    }
    const onSave = vi.fn()
    render(<ProjectRecordForm localDemo project={project} onSave={onSave} onClose={vi.fn()} />)
    expect(screen.queryByLabelText('Perusahaan klien')).toBeNull()
    expect(screen.getByLabelText('Kerjasama dengan:')).toHaveValue('Pak Adit')
    expect(screen.getByLabelText('Kerjasama dengan:')).not.toBeRequired()
    expect(screen.getByRole('combobox', { name: /Nama klien/ })).toBeRequired()
    expect(screen.queryByText('Pilih klien lama atau ketik nama baru.')).toBeNull()
    expect(screen.queryByText('Semua transaksi Project ini masuk ke dompet ini.')).toBeNull()
    expect(screen.queryByText('Sesuai dompet yang dipilih.')).toBeNull()
    fireEvent.change(screen.getByRole('combobox', { name: /Nama klien/ }), { target: { value: 'Klien baru' } })
    fireEvent.change(screen.getByLabelText('Kerjasama dengan:'), { target: { value: ' Ibu Maya ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Simpan Project' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ client_company: 'PT Lama', referral_name: 'Ibu Maya' })))
  })
  it('submits the canonical issuer mapping from the selected wallet/company pair without exposing admin fields', async () => {
    const onSave = vi.fn(async () => undefined)
    render(<ProjectRecordForm onSave={onSave} onClose={vi.fn()} />)

    expect(screen.queryByLabelText('Profil penerbit')).toBeNull()
    expect(screen.getByLabelText('Dompet', { selector: 'select' })).toHaveValue('CV HB(101)')
    expect(screen.getByLabelText('Unit usaha')).toHaveValue('HOLLA')
    expect(screen.queryByLabelText('Status Project')).toBeNull()
    expect(screen.getByText('Semua transaksi Project ini masuk ke dompet ini.')).toBeTruthy()
    expect(screen.getByText('Sesuai dompet yang dipilih.')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('Nama Project'), { target: { value: 'Project produksi' } })
    fireEvent.change(screen.getByRole('combobox', { name: /Nama klien/ }), { target: { value: 'Klien produksi' } })
    fireEvent.click(screen.getByRole('button', { name: 'Simpan Project' }))

    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      issuer_key: 'hollawall',
      wallet: 'CV HB(101)',
      company: 'HOLLA',
      status: 'active',
    })))
  })

  it('reuses a historical client without changing project wallet or issuer', () => {
    const client = {
      ...createEmptyProjectDraft('2026-10-01'), id: '11111111-1111-4111-8111-111111111111',
      name: 'Project lama', client_name: 'Ibu Naufal', client_company: 'PT Klien',
      client_contact: '0812000000', client_address: 'Surabaya', issuer_key: 'hollawall',
      wallet: 'CV HB(101)', company: 'HOLLA', status: 'completed', lock_version: 2,
      archived_at: null, created_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-02T00:00:00Z',
    } as ProjectRecord
    render(<ProjectRecordForm clients={[client]} onSave={vi.fn()} onClose={vi.fn()} />)
    const clientInput = screen.getByRole('combobox', { name: /Nama klien/ })
    fireEvent.change(clientInput, { target: { value: 'Ibu Naufal' } })
    fireEvent.click(screen.getByRole('option', { name: /Ibu Naufal/ }))
    expect(clientInput).toHaveValue('Ibu Naufal')
    expect(screen.queryByLabelText('Perusahaan klien')).toBeNull()
    expect(screen.getByLabelText('Kontak klien')).toHaveValue('0812000000')
    expect(screen.getByLabelText('Dompet', { selector: 'select' })).toHaveValue('CV HB(101)')
  })

  it('submits the project referral on the backend form', async () => {
    const onSave = vi.fn()
    render(<ProjectRecordForm onSave={onSave} onClose={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Nama Project'), { target: { value: 'Project baru' } })
    fireEvent.change(screen.getByRole('combobox', { name: /Nama klien/ }), { target: { value: 'Klien' } })
    fireEvent.change(screen.getByLabelText('Kerjasama dengan:'), { target: { value: 'Pak Adit' } })
    fireEvent.click(screen.getByRole('button', { name: 'Simpan Project' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ referral_name: 'Pak Adit' })))
  })

  it('keeps unit choices constrained to the selected wallet', () => {
    render(<ProjectRecordForm onSave={vi.fn()} onClose={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Dompet', { selector: 'select' }), { target: { value: 'TX SBY(216)' } })
    expect(screen.getByLabelText('Unit usaha')).toHaveValue('TEXTURIN-Surabaya')
    expect(screen.getByRole('option', { name: 'TEXTURIN-Surabaya' })).toBeTruthy()
    expect(screen.queryByRole('option', { name: 'HOLLA' })).toBeNull()
    expect(screen.queryByRole('option', { name: 'TX SBY' })).toBeNull()
    expect(screen.getByLabelText('Unit usaha').querySelectorAll('option')).toHaveLength(1)
    expect(screen.queryByLabelText('Profil penerbit')).toBeNull()
  })

  it('binds Texturin Bali to its own payment profile', () => {
    render(<ProjectRecordForm onSave={vi.fn()} onClose={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Dompet', { selector: 'select' }), { target: { value: 'TX BALI(087)' } })
    expect(screen.getByLabelText('Unit usaha')).toHaveValue('TEXTURIN-Bali')
    expect(screen.queryByLabelText('Profil penerbit')).toBeNull()
  })

  it('offers exactly HOLLA and HOJJA for wallet 101', () => {
    render(<ProjectRecordForm onSave={vi.fn()} onClose={vi.fn()} />)
    const units = screen.getByLabelText('Unit usaha')
    expect([...units.querySelectorAll('option')].map((option) => option.textContent)).toEqual(['HOLLA', 'HOJJA'])
    expect(screen.queryByRole('option', { name: 'CV HB' })).toBeNull()
  })

  it('stacks client address and contract notes as full-width fields in order', () => {
    render(<ProjectRecordForm onSave={vi.fn()} onClose={vi.fn()} />)

    const address = screen.getByLabelText('Alamat klien')
    const notes = screen.getByLabelText('Catatan kontrak')
    const addressLabel = address.closest('label')!
    const notesLabel = notes.closest('label')!
    const grid = addressLabel.parentElement!

    expect(grid).toHaveClass('document-field-grid')
    expect(notesLabel.parentElement).toBe(grid)
    expect(addressLabel).toHaveClass('wide')
    expect(notesLabel).toHaveClass('wide')
    expect(addressLabel.compareDocumentPosition(notesLabel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(addressLabel.firstChild?.textContent).toBe('Alamat klien')
    expect(notesLabel.firstChild?.textContent).toBe('Catatan kontrak')
  })

  it('traps focus, closes on Escape, and returns focus to the opener', async () => {
    function Harness() {
      const [open, setOpen] = React.useState(false)
      return <><button type="button" onClick={() => setOpen(true)}>Buka formulir</button>{open && <ProjectRecordForm onSave={vi.fn()} onClose={() => setOpen(false)} />}</>
    }
    render(<Harness />)
    const opener = screen.getByRole('button', { name: 'Buka formulir' })
    opener.focus()
    fireEvent.click(opener)

    const dialog = screen.getByRole('dialog', { name: 'Buat Project' })
    const close = screen.getByRole('button', { name: 'Tutup form Project' })
    const save = screen.getByRole('button', { name: 'Simpan Project' })
    save.focus()
    fireEvent.keyDown(dialog, { key: 'Tab' })
    expect(close).toHaveFocus()

    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(opener).toHaveFocus()
  })
})
