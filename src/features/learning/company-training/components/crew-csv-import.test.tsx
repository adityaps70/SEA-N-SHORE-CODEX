import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CrewCsvPreview } from '../crew-import-actions'

const mocks = vi.hoisted(() => ({ previewCrewCsvAction: vi.fn(), sendCrewCsvAction: vi.fn(), refresh: vi.fn() }))
vi.mock('../crew-import-actions', () => ({ previewCrewCsvAction: mocks.previewCrewCsvAction, sendCrewCsvAction: mocks.sendCrewCsvAction }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }))

import { CrewCsvImport, CrewCsvPreviewTable } from './crew-csv-import'

const COMPANY = '11111111-1111-4111-8111-111111111111'

const preview: CrewCsvPreview = {
  total: 3,
  ready: 1,
  withErrors: 2,
  limits: { dailyLimit: 300, dailyLeft: 300, staffLimit: 50, staffLeft: 12 },
  rows: [
    { row: 2, email: 'crew-001@example.test', rank: 'Master', vessel: 'MV Placeholder', error: null },
    { row: 3, email: 'not-an-email', rank: null, vessel: null, error: 'Not a valid email address' },
    { row: 4, email: 'crew-001@example.test', rank: 'Bosun', vessel: null, error: 'Same email as row 2 in this file' },
  ],
}

describe('staff CSV import (private training 3b)', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(() => cleanup())

  it('shows counts, the limits and every row with its check', () => {
    render(<CrewCsvPreviewTable preview={preview} />)
    expect(screen.getByRole('status')).toHaveTextContent('3 rows: 1 ready to invite, 2 rows have a problem.')
    expect(screen.getByText(/You can send 300 more invitations today \(limit 300 in 24 hours\)\. Your staff limit is 50: 12 places are left/)).toBeInTheDocument()
    const table = screen.getByRole('table', { name: 'Rows in the file and whether each can be invited' })
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows.map((row) => within(row).getAllByRole('cell').map((cell) => cell.textContent))).toEqual([
      ['2', 'crew-001@example.test', 'Master', 'MV Placeholder', 'OK'],
      ['3', 'not-an-email', '', '', 'Not a valid email address'],
      ['4', 'crew-001@example.test', 'Bosun', '', 'Same email as row 2 in this file'],
    ])

    fireEvent.click(screen.getByLabelText('Show only rows with a problem'))
    expect(within(table).getAllByRole('row')).toHaveLength(3)
    expect(within(table).queryByText('OK')).not.toBeInTheDocument()
  })

  it('warns when more rows are ready than the limits allow now', () => {
    render(<CrewCsvPreviewTable preview={{ ...preview, ready: 40, limits: { dailyLimit: 300, dailyLeft: 25, staffLimit: null, staffLeft: null } }} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Only 25 invitations can be sent now.')
    expect(screen.getByText('You can send 25 more invitations today (limit 300 in 24 hours).')).toBeInTheDocument()
  })

  it('checks the pasted rows first, then sends the same text', async () => {
    mocks.previewCrewCsvAction.mockResolvedValue({ ok: true, preview })
    mocks.sendCrewCsvAction.mockResolvedValue({ ok: true, message: 'Sent 1 invitation. Each person gets an email to accept. 2 rows were skipped because of a problem.' })
    render(<CrewCsvImport companyId={COMPANY} />)
    expect(screen.queryByRole('button', { name: /Send/ })).not.toBeInTheDocument()
    const text = 'email,rank,vessel\ncrew-001@example.test,Master,MV Placeholder'
    fireEvent.change(screen.getByLabelText('Or paste the rows'), { target: { value: text } })
    fireEvent.click(screen.getByRole('button', { name: 'Check the list' }))
    expect(await screen.findByRole('table')).toBeInTheDocument()
    expect(mocks.previewCrewCsvAction).toHaveBeenCalledWith(COMPANY, text)
    expect(mocks.sendCrewCsvAction).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Send 1 invitation' }))
    await waitFor(() => expect(mocks.sendCrewCsvAction).toHaveBeenCalledWith(COMPANY, text))
    expect(await screen.findByText(/Sent 1 invitation\./)).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(mocks.refresh).toHaveBeenCalled()
  })

  it('reads an uploaded .csv file and shows a refusal from the server', async () => {
    mocks.previewCrewCsvAction.mockResolvedValue({ ok: false, error: 'This file has 501 rows. Add up to 500 people at a time: split the file and import the rest separately.' })
    render(<CrewCsvImport companyId={COMPANY} />)
    const file = new File(['crew-001@example.test,Master,MV Placeholder\n'], 'staff.csv', { type: 'text/csv' })
    fireEvent.change(screen.getByLabelText('CSV file'), { target: { files: [file] } })
    expect(await screen.findByText('Loaded staff.csv. You can also edit the rows below.')).toBeInTheDocument()
    expect(screen.getByLabelText('Or paste the rows')).toHaveValue('crew-001@example.test,Master,MV Placeholder\n')
    fireEvent.click(screen.getByRole('button', { name: 'Check the list' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('This file has 501 rows.')
    expect(screen.queryByRole('button', { name: /Send/ })).not.toBeInTheDocument()
  })

  it('drops the preview when the rows change, so only checked text is sent', async () => {
    mocks.previewCrewCsvAction.mockResolvedValue({ ok: true, preview })
    render(<CrewCsvImport companyId={COMPANY} />)
    fireEvent.change(screen.getByLabelText('Or paste the rows'), { target: { value: 'crew-001@example.test' } })
    fireEvent.click(screen.getByRole('button', { name: 'Check the list' }))
    expect(await screen.findByRole('table')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Or paste the rows'), { target: { value: 'crew-002@example.test' } })
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Send/ })).not.toBeInTheDocument()
  })
})
