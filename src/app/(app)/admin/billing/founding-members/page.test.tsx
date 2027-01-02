import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireAdminAccess: vi.fn(),
  getSetting: vi.fn(),
  adminOrders: vi.fn(),
  card: vi.fn(),
}))

vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('NEXT_NOT_FOUND') }, useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('@/features/admin/admin-access', () => ({ requireAdminAccess: mocks.requireAdminAccess }))
vi.mock('@/features/site-settings/repository', () => ({ siteSettingsRepository: { get: mocks.getSetting } }))
vi.mock('@/features/billing/founding-member-repository', () => ({ createFoundingMemberRepository: () => ({ adminOrders: mocks.adminOrders, card: mocks.card }) }))
vi.mock('@/features/billing/founding-member-admin-actions', () => ({
  saveFoundingMemberSettingsAction: vi.fn(),
  refundFoundingMemberOrderAction: vi.fn(),
  finishFoundingMemberOrderAction: vi.fn(),
}))

import AdminFoundingMembersPage from './page'

const NOW = new Date('2027-01-08T06:00:00.000Z')
const base = {
  profileId: '11111111-1111-4111-8111-111111111111',
  providerOrderId: 'pln_x',
  providerSessionId: null,
  status: 'paid',
  amountMinor: 5_000_000,
  currency: 'INR',
  paidAt: '2027-01-05T06:00:00.000Z',
  refundDueReason: null,
  refundStatus: null,
  accessGrantedAt: '2027-01-05T06:00:01.000Z',
  accessRevokedAt: null,
  buyerName: 'Placeholder Member',
  buyerSlug: 'placeholder-member',
  invoiceNumber: 'SNS/2026-27/000001',
  secondPayment: false,
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  vi.clearAllMocks()
  mocks.requireAdminAccess.mockResolvedValue({ id: 'admin' })
  mocks.getSetting.mockResolvedValue({ enabled: false, seatLimit: 10, endsAt: null })
  mocks.card.mockResolvedValue({ visible: false })
  mocks.adminOrders.mockResolvedValue([])
})

const rowFor = (name: string) => screen.getByText(name, { selector: 'a, span' }).closest('tr') as HTMLElement

describe('Admin › Billing › Founding Members', () => {
  it('is only for platform administrators', async () => {
    mocks.requireAdminAccess.mockRejectedValue(new Error('admin_forbidden'))
    await expect(AdminFoundingMembersPage()).rejects.toThrow('NEXT_NOT_FOUND')
    expect(mocks.requireAdminAccess).toHaveBeenCalledWith('platform')
  })

  it('shows the switch off and an empty buyer list', async () => {
    render(await AdminFoundingMembersPage())
    expect(screen.getByText('Off: the card is hidden and checkout is refused.')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: /On sale on the website/ })).not.toBeChecked()
    expect(screen.getByRole('spinbutton', { name: 'Places' })).toHaveValue(10)
    expect(screen.getByText('No buyers yet')).toBeInTheDocument()
  })

  it('shows places left, every buyer with invoice and state, and the right action for each', async () => {
    mocks.getSetting.mockResolvedValue({ enabled: true, seatLimit: 10, endsAt: '2027-02-28T18:29:59.000Z' })
    mocks.card.mockResolvedValue({ visible: true, status: 'open', seatLimit: 10, seatsLeft: 7, endsAt: '2027-02-28T18:29:59.000Z' })
    mocks.adminOrders.mockResolvedValue([
      { ...base, id: 'a', buyerName: 'Member Active', buyerSlug: 'member-active', secondPayment: true },
      { ...base, id: 'b', buyerName: 'Member Waiting', buyerSlug: 'member-waiting', accessGrantedAt: null },
      { ...base, id: 'c', buyerName: 'Member Refunded', buyerSlug: 'member-refunded', status: 'refunded', accessRevokedAt: '2027-01-06T06:00:00.000Z' },
      { ...base, id: 'd', buyerName: null, buyerSlug: null, refundStatus: 'pending' },
    ])
    render(await AdminFoundingMembersPage())

    expect(screen.getByText(/7 of 10 places left/)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Buyers (3 kept)' })).toBeInTheDocument()

    const active = rowFor('Member Active')
    expect(active).toHaveTextContent('Active')
    expect(active).toHaveTextContent('SNS/2026-27/000001')
    expect(active).toHaveTextContent('4 days left')
    expect(active).toHaveTextContent('Paid twice')
    expect(within(active).getByRole('button', { name: 'Refund…' })).toBeInTheDocument()
    expect(within(active).queryByRole('button', { name: 'Finish' })).toBeNull()

    const waiting = rowFor('Member Waiting')
    expect(waiting).toHaveTextContent('Waiting to start')
    expect(within(waiting).getByRole('button', { name: 'Finish' })).toBeInTheDocument()

    const refunded = rowFor('Member Refunded')
    expect(refunded).toHaveTextContent('Refunded')
    expect(refunded).toHaveTextContent('Closed')
    expect(within(refunded).queryByRole('button')).toBeNull()

    const pending = rowFor('Closed account')
    expect(pending).toHaveTextContent('Refund pending')
    expect(within(pending).queryByRole('button')).toBeNull()
  })

  it('says so when the orders cannot be loaded', async () => {
    mocks.adminOrders.mockRejectedValue(Object.assign(new Error('down'), { code: 'ECONNREFUSED' }))
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    render(await AdminFoundingMembersPage())
    expect(screen.getByRole('alert')).toHaveTextContent('The orders could not be loaded')
  })
})
