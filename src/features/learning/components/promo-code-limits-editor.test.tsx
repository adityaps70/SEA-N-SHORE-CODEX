import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  updatePromoCodeLimits: vi.fn(),
}))

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }))
vi.mock('../promo-code-actions', () => ({ updatePromoCodeLimits: mocks.updatePromoCodeLimits }))

import { PromoCodeLimitsEditor } from './promo-code-limits-editor'

const codeId = '66666666-6666-4666-8666-666666666666'
const hundred = { discountType: 'percent' as const, percentOff: '100', amountOffMinor: null, currency: null, maxDiscountMinor: null }
const warning = 'This code makes the course free for anyone who has it. Set a total limit and an end date.'

function open(props: Partial<React.ComponentProps<typeof PromoCodeLimitsEditor>> = {}) {
  render(<PromoCodeLimitsEditor codeId={codeId} code="FIXTURE100" terms={hundred} usageLimit={null} validUntil={null} {...props} />)
  fireEvent.click(screen.getByRole('button', { name: 'Edit limits for FIXTURE100' }))
}

afterEach(() => cleanup())

beforeEach(() => {
  vi.clearAllMocks()
  mocks.updatePromoCodeLimits.mockResolvedValue({ ok: true })
})

describe('PromoCodeLimitsEditor (owner, 28 Dec)', () => {
  it('saves new total uses and an end date (end of that day in India), with the warning gone once both are set', async () => {
    open()
    expect(screen.getByRole('note')).toHaveTextContent(warning)
    fireEvent.change(screen.getByLabelText(/Total uses/), { target: { value: '40' } })
    fireEvent.change(screen.getByLabelText(/Valid until/), { target: { value: '2027-01-31' } })
    expect(screen.queryByRole('note')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(mocks.updatePromoCodeLimits).toHaveBeenCalledWith({ codeId, usageLimit: 40, validUntil: '2027-01-31T18:29:59.000Z', endNow: false }))
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalled())
  })

  it('clears both limits, and ends a code now', async () => {
    open({ usageLimit: 10, validUntil: '2027-01-31T18:29:59.000Z' })
    expect(screen.getByLabelText(/Total uses/)).toHaveValue('10')
    expect(screen.getByLabelText(/Valid until/)).toHaveValue('2027-01-31')
    fireEvent.change(screen.getByLabelText(/Total uses/), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText(/Valid until/), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(mocks.updatePromoCodeLimits).toHaveBeenCalledWith({ codeId, usageLimit: null, validUntil: null, endNow: false }))

    cleanup()
    open({ usageLimit: 10 })
    fireEvent.click(screen.getByRole('button', { name: 'End now' }))
    await waitFor(() => expect(mocks.updatePromoCodeLimits).toHaveBeenLastCalledWith({ codeId, usageLimit: 10, validUntil: null, endNow: true }))
  })

  it('keeps an end date left as it was exactly (a code ended earlier today stays ended)', async () => {
    open({ usageLimit: 5, validUntil: '2026-12-28T04:30:00.000Z' })
    fireEvent.change(screen.getByLabelText(/Total uses/), { target: { value: '6' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(mocks.updatePromoCodeLimits).toHaveBeenCalledWith({ codeId, usageLimit: 6, validUntil: '2026-12-28T04:30:00.000Z', endNow: false }))
  })

  it('shows the server’s refusal (total uses below the uses taken) and stays open', async () => {
    mocks.updatePromoCodeLimits.mockResolvedValue({ ok: false, error: 'This code has already been used 3 times. Set the total uses to at least 3, or leave it empty for no limit.' })
    open()
    fireEvent.change(screen.getByLabelText(/Total uses/), { target: { value: '2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Set the total uses to at least 3')
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument()
    expect(mocks.refresh).not.toHaveBeenCalled()
  })
})
