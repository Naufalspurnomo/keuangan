import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import PresensiExportActions from './PresensiExportActions'
import { NotificationProvider } from './Notifications'

afterEach(() => cleanup())
it('disables export for a filter that cannot be reproduced safely', () => {
  render(<PresensiExportActions getRecords={vi.fn()} scope="Project" disabledReason="Pilih status lain untuk mengekspor." />)
  expect(screen.getByRole('button', { name: 'Ekspor Excel' })).toBeDisabled()
  expect(screen.getByText('Pilih status lain untuk mengekspor.')).toBeInTheDocument()
})

it('reports a retrieval error and does not start a download', async () => {
  const retrieve = vi.fn().mockRejectedValue(new Error('Data tidak lengkap.'))
  render(<NotificationProvider><PresensiExportActions getRecords={retrieve} scope="Project" /></NotificationProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'Ekspor Excel' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Data tidak lengkap.')
  expect(retrieve).toHaveBeenCalledOnce()
})
