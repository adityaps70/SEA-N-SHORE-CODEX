import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  setSwitch: vi.fn(),
  addEarly: vi.fn(),
  removeEarly: vi.fn(),
  setDays: vi.fn(),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }))
vi.mock('../trial-admin-actions', () => ({
  setPlanTrialSwitchAction: mocks.setSwitch,
  addEarlyAccessAction: mocks.addEarly,
  removeEarlyAccessAction: mocks.removeEarly,
  setTestTrialDaysAction: mocks.setDays,
}))

import { EarlyAccessManager, PlanTrialSwitch, TestTrialDaysForm } from './admin-trial-settings'

const MEMBER = '22222222-2222-4222-8222-222222222222'

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => cleanup())

describe('Free trials from 1 Jan 2027 controls (owner, 10 Dec)', () => {
  it('turns a switch on, shows the answer and refreshes the page', async () => {
    mocks.setSwitch.mockResolvedValue({ ok: true, message: 'The 48-hour refund is on.' })
    render(<PlanTrialSwitch setting="refundWindow48h" enabled={false} label="48-hour refund after the first trial payment" explanation="Refunds are made by hand." />)
    expect(screen.getByText(/48-hour refund after the first trial payment/)).toHaveTextContent('Off')
    fireEvent.click(screen.getByRole('button', { name: 'Turn on: 48-hour refund after the first trial payment' }))
    expect(await screen.findByText('The 48-hour refund is on.')).toBeInTheDocument()
    expect(mocks.setSwitch).toHaveBeenCalledWith({ setting: 'refundWindow48h', enabled: true })
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalled())
  })

  it('shows a refusal and does not refresh', async () => {
    mocks.setSwitch.mockResolvedValue({ ok: false, error: 'Only Sea N Shore administrators can change this setting.' })
    render(<PlanTrialSwitch setting="trialsOutsideIndia" enabled label="Members outside India can start the auto-pay trial" explanation="Outside India means…" />)
    fireEvent.click(screen.getByRole('button', { name: 'Turn off: Members outside India can start the auto-pay trial' }))
    expect(await screen.findByText('Only Sea N Shore administrators can change this setting.')).toBeInTheDocument()
    expect(mocks.setSwitch).toHaveBeenCalledWith({ setting: 'trialsOutsideIndia', enabled: false })
    expect(mocks.refresh).not.toHaveBeenCalled()
  })

  it('adds a member from the pasted id and removes a listed one', async () => {
    mocks.addEarly.mockResolvedValue({ ok: true, message: 'Placeholder Tester can start the auto-pay trial now.' })
    mocks.removeEarly.mockResolvedValue({ ok: true, message: 'The member no longer has early access.' })
    render(<EarlyAccessManager open entries={[{ kind: 'profile', id: MEMBER, name: 'Placeholder Tester', href: `/admin/users/${MEMBER}` }]} />)
    const input = screen.getByLabelText('Add a member')
    expect(screen.getAllByRole('button', { name: 'Add' })[0]).toBeDisabled()
    fireEvent.change(input, { target: { value: `/admin/users/${MEMBER}` } })
    fireEvent.click(screen.getAllByRole('button', { name: 'Add' })[0]!)
    expect(await screen.findByText('Placeholder Tester can start the auto-pay trial now.')).toBeInTheDocument()
    expect(mocks.addEarly).toHaveBeenCalledWith({ kind: 'profile', account: `/admin/users/${MEMBER}` })
    await waitFor(() => expect(input).toHaveValue(''))

    fireEvent.click(screen.getByRole('button', { name: 'Remove Placeholder Tester from early access' }))
    await waitFor(() => expect(mocks.removeEarly).toHaveBeenCalledWith({ kind: 'profile', id: MEMBER }))
  })

  it('adds an organization, and offers no adding once early access is closed', async () => {
    mocks.addEarly.mockResolvedValue({ ok: false, error: 'No organization has this id. Check it and try again.' })
    const { rerender } = render(<EarlyAccessManager open entries={[]} />)
    expect(screen.getByText('Nobody has early access.')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Add an organization'), { target: { value: 'not an id' } })
    fireEvent.click(screen.getAllByRole('button', { name: 'Add' })[1]!)
    expect(await screen.findByText('No organization has this id. Check it and try again.')).toBeInTheDocument()
    expect(mocks.addEarly).toHaveBeenCalledWith({ kind: 'company', account: 'not an id' })
    expect(screen.getByLabelText('Add an organization')).toHaveValue('not an id')
    rerender(<EarlyAccessManager open={false} entries={[]} />)
    expect(screen.queryByLabelText('Add a member')).not.toBeInTheDocument()
  })

  it('saves the test trial length as typed, empty for 1 month', async () => {
    mocks.setDays.mockResolvedValue({ ok: true, message: 'Early-access trials last 1 month.' })
    render(<TestTrialDaysForm days={5} min={2} max={31} />)
    const input = screen.getByLabelText('Test trial length (days)')
    expect(input).toHaveValue('5')
    expect(screen.getByText(/Leave empty for 1 month, or enter 2–31 days\. Applies only to early-access accounts before 1 Jan 2027\./)).toBeInTheDocument()
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save length' }))
    expect(await screen.findByText('Early-access trials last 1 month.')).toBeInTheDocument()
    expect(mocks.setDays).toHaveBeenCalledWith({ days: '' })
  })
})
