import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  savePrivateTraining: vi.fn(),
  switchOffPrivateTraining: vi.fn(),
  giveOrganizationProUntil: vi.fn(),
}))

vi.mock('../private-training-admin-actions', () => ({
  savePrivateTraining: mocks.savePrivateTraining,
  switchOffPrivateTraining: mocks.switchOffPrivateTraining,
  giveOrganizationProUntil: mocks.giveOrganizationProUntil,
}))

import { AdminPrivateTrainingPanel, type AdminPrivateTrainingSettings } from './admin-private-training-panel'
import { AdminOrganizationProGrant } from './admin-organization-pro-grant'

const companyId = '44444444-4444-4444-8444-444444444444'
const noUsage = { staffUsed: 0, activeCourses: 0, videoSeconds: 0, viewingSeconds: { thisMonth: 0, total: 0 } }
const onSettings: AdminPrivateTrainingSettings = {
  enabled: true,
  open: true,
  endsAt: '2099-06-30T18:30:00.000Z',
  staffLimit: 100,
  videoHoursLimit: 20,
  activeCourseLimit: 40,
  dailyInviteLimit: 300,
}

afterEach(() => cleanup())

beforeEach(() => {
  vi.clearAllMocks()
  mocks.savePrivateTraining.mockResolvedValue({ ok: true, message: 'Private training is on for this organization.' })
  mocks.switchOffPrivateTraining.mockResolvedValue({ ok: true, message: 'Private training is off.' })
})

const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement

/**
 * The server's answer (a field message, the confirm step) is shown a moment before React finishes the transition, and
 * until then the buttons stay disabled, so a click that lands in that moment is ignored (a real admin can't click a
 * disabled button either). Under a busy test run that moment is long enough to lose the click, so wait for the button
 * to be enabled before clicking it.
 */
async function clickWhenEnabled(name: string) {
  const button = (await screen.findByRole('button', { name })) as HTMLButtonElement
  await waitFor(() => expect(button.disabled).toBe(false))
  fireEvent.click(button)
}

describe('switching private training on', () => {
  it('leaves the staff limit, video hours and end date empty, and fills in only the two limits with defaults', () => {
    render(<AdminPrivateTrainingPanel companyId={companyId} verified closed={false} settings={null} usage={noUsage} />)

    expect(input('Staff limit').value).toBe('')
    expect(input('Video hours limit').value).toBe('')
    expect(input('End date').value).toBe('')
    expect(input('Active course limit').value).toBe('40')
    expect(input('Daily invitation limit').value).toBe('300')
    for (const label of ['Staff limit', 'Video hours limit', 'End date', 'Active course limit', 'Daily invitation limit']) {
      expect(input(label).required).toBe(true)
    }
    expect(input('Daily invitation limit').max).toBe('500')
  })

  it('never fills in the required values from an earlier switch-on', () => {
    render(
      <AdminPrivateTrainingPanel
        companyId={companyId}
        verified
        closed={false}
        settings={{ ...onSettings, enabled: false, open: false, activeCourseLimit: 25, dailyInviteLimit: 450 }}
        usage={noUsage}
      />,
    )

    expect(input('Staff limit').value).toBe('')
    expect(input('Video hours limit').value).toBe('')
    expect(input('End date').value).toBe('')
    expect(input('Active course limit').value).toBe('25')
    expect(input('Daily invitation limit').value).toBe('450')
  })

  it('sends exactly what the admin entered and shows the server’s field messages', async () => {
    mocks.savePrivateTraining.mockResolvedValueOnce({ ok: false, error: 'Check the highlighted fields.', fieldErrors: { staffLimit: 'Enter the staff limit.' } })
    render(<AdminPrivateTrainingPanel companyId={companyId} verified closed={false} settings={null} usage={noUsage} />)

    fireEvent.click(screen.getByRole('button', { name: 'Switch on private training' }))
    expect(await screen.findByText('Enter the staff limit.')).toBeTruthy()
    expect(mocks.savePrivateTraining).toHaveBeenCalledWith(companyId, 'switch_on', {
      staffLimit: '', videoHoursLimit: '', activeCourseLimit: '40', dailyInviteLimit: '300', endsOn: '',
    })

    fireEvent.change(input('Staff limit'), { target: { value: '120' } })
    fireEvent.change(input('Video hours limit'), { target: { value: '30' } })
    fireEvent.change(input('End date'), { target: { value: '2099-06-30' } })
    await clickWhenEnabled('Switch on private training')
    expect(await screen.findByText('Private training is on for this organization.')).toBeTruthy()
    expect(mocks.savePrivateTraining).toHaveBeenLastCalledWith(companyId, 'switch_on', {
      staffLimit: '120', videoHoursLimit: '30', activeCourseLimit: '40', dailyInviteLimit: '300', endsOn: '2099-06-30',
    })
  })
})

describe('private training that is on', () => {
  it('shows usage against each limit, with warnings at 80% and 100%', () => {
    render(
      <AdminPrivateTrainingPanel
        companyId={companyId}
        verified
        closed={false}
        settings={onSettings}
        usage={{ staffUsed: 85, activeCourses: 40, videoSeconds: 3 * 3600, viewingSeconds: { thisMonth: 1800, total: 7200 } }}
      />,
    )

    expect(screen.getByText(/On until 2099-06-30/)).toBeTruthy()
    expect(screen.getByText('85 of 100')).toBeTruthy()
    expect(screen.getByText('Over 80% of the limit.')).toBeTruthy()
    expect(screen.getByText('40 of 40')).toBeTruthy()
    expect(screen.getByText(/At the limit/)).toBeTruthy()
    expect(screen.getByText('3 of 20 hours')).toBeTruthy()
    expect(screen.getByText(/0.5 hours this month · 2 hours in total/)).toBeTruthy()
  })

  it('edits the limits with the current values filled in', async () => {
    render(<AdminPrivateTrainingPanel companyId={companyId} verified closed={false} settings={onSettings} usage={noUsage} />)

    fireEvent.click(screen.getByRole('button', { name: 'Edit limits and end date' }))
    expect(input('Staff limit').value).toBe('100')
    expect(input('End date').value).toBe('2099-06-30')
    fireEvent.change(input('Daily invitation limit'), { target: { value: '500' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save limits' }))
    await waitFor(() => expect(mocks.savePrivateTraining).toHaveBeenCalledWith(companyId, 'update', expect.objectContaining({ dailyInviteLimit: '500', staffLimit: '100' })))
  })

  it('switches off only after the confirm step', async () => {
    render(<AdminPrivateTrainingPanel companyId={companyId} verified closed={false} settings={onSettings} usage={noUsage} />)

    fireEvent.click(screen.getByRole('button', { name: 'Switch off' }))
    expect(mocks.switchOffPrivateTraining).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Keep it on' }))
    expect(mocks.switchOffPrivateTraining).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Switch off' }))
    fireEvent.click(screen.getByRole('button', { name: 'Yes, switch off' }))
    await waitFor(() => expect(mocks.switchOffPrivateTraining).toHaveBeenCalledWith(companyId))
  })
})

describe('Give Organization Pro until a date', () => {
  it('shows the warning and changes nothing when the organization already pays', async () => {
    mocks.giveOrganizationProUntil.mockResolvedValue({ ok: false, warning: true, error: 'This organization already pays for a plan. Nothing was changed.' })
    render(<AdminOrganizationProGrant companyId={companyId} />)

    fireEvent.change(screen.getByLabelText('Until'), { target: { value: '2099-01-31' } })
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Placeholder pilot agreement' } })
    fireEvent.click(screen.getByRole('button', { name: 'Give Organization Pro' }))

    expect(await screen.findByText('This organization already pays for a plan. Nothing was changed.')).toBeTruthy()
    expect(mocks.giveOrganizationProUntil).toHaveBeenCalledWith({ companyId, until: '2099-01-31', reason: 'Placeholder pilot agreement' })
    expect(screen.getByText('This organization already pays for a plan. Nothing was changed.').getAttribute('role')).toBe('alert')
  })

  it('replaces a free plan given by the team only after the confirm step, showing what is there now', async () => {
    mocks.giveOrganizationProUntil
      .mockResolvedValueOnce({
        ok: false,
        confirmReplace: {
          what: 'free plan',
          current: 'This organization has a free plan given by the Sea N Shore team: Organization Pro, no end date.',
          question: 'Replace the free plan with Organization Pro until 2099-01-31?',
          warning: null,
        },
      })
      .mockResolvedValueOnce({ ok: true, message: 'The free plan was replaced: Organization Pro until 2099-01-31. It ends by itself; no payment or auto-pay was set up.' })
    render(<AdminOrganizationProGrant companyId={companyId} />)

    fireEvent.change(screen.getByLabelText('Until'), { target: { value: '2099-01-31' } })
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Placeholder pilot agreement' } })
    fireEvent.click(screen.getByRole('button', { name: 'Give Organization Pro' }))

    const confirm = await screen.findByRole('group', { name: 'Confirm replacing the free plan' })
    expect(confirm.textContent).toContain('This organization has a free plan given by the Sea N Shore team: Organization Pro, no end date.')
    expect(confirm.textContent).toContain('Replace the free plan with Organization Pro until 2099-01-31?')
    // No earlier-date warning for a free plan with no end.
    expect(confirm.textContent).not.toContain('earlier than the current one')
    // The first request never asks to replace.
    expect(mocks.giveOrganizationProUntil).toHaveBeenCalledTimes(1)
    expect(mocks.giveOrganizationProUntil).toHaveBeenLastCalledWith({ companyId, until: '2099-01-31', reason: 'Placeholder pilot agreement' })
    expect((screen.getByRole('button', { name: 'Give Organization Pro' }) as HTMLButtonElement).disabled).toBe(true)

    await clickWhenEnabled('Yes, replace the free plan')
    expect(await screen.findByText(/The free plan was replaced: Organization Pro until 2099-01-31/)).toBeTruthy()
    expect(mocks.giveOrganizationProUntil).toHaveBeenCalledTimes(2)
    expect(mocks.giveOrganizationProUntil).toHaveBeenLastCalledWith({ companyId, until: '2099-01-31', reason: 'Placeholder pilot agreement', replaceFreePlan: true })
    expect(screen.queryByRole('group', { name: 'Confirm replacing the free plan' })).toBeNull()
  })

  it('changes nothing when the admin keeps the free plan or edits the date while the confirm is open', async () => {
    mocks.giveOrganizationProUntil.mockResolvedValue({
      ok: false,
      confirmReplace: {
        what: 'free plan',
        current: 'This organization has a free plan given by the Sea N Shore team: 3 free abilities, until 2099-03-31.',
        question: 'Replace the free plan with Organization Pro until 2099-01-31?',
        warning: 'The new end date (2099-01-31) is earlier than the current one (2099-03-31). The organization will lose access sooner.',
      },
    })
    render(<AdminOrganizationProGrant companyId={companyId} />)

    fireEvent.change(screen.getByLabelText('Until'), { target: { value: '2099-01-31' } })
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Placeholder pilot agreement' } })
    fireEvent.click(screen.getByRole('button', { name: 'Give Organization Pro' }))
    await screen.findByRole('group', { name: 'Confirm replacing the free plan' })

    await clickWhenEnabled('Keep the free plan')
    expect(screen.queryByRole('group', { name: 'Confirm replacing the free plan' })).toBeNull()

    await clickWhenEnabled('Give Organization Pro')
    await screen.findByRole('group', { name: 'Confirm replacing the free plan' })
    fireEvent.change(screen.getByLabelText('Until'), { target: { value: '2099-02-28' } })
    expect(screen.queryByRole('group', { name: 'Confirm replacing the free plan' })).toBeNull()

    expect(mocks.giveOrganizationProUntil).toHaveBeenCalledTimes(2)
    for (const call of mocks.giveOrganizationProUntil.mock.calls) expect(call[0]).not.toHaveProperty('replaceFreePlan')
  })

  it('replaces a free trial with no auto-pay after the confirm, showing its end date and the earlier-date warning first', async () => {
    mocks.giveOrganizationProUntil
      .mockResolvedValueOnce({
        ok: false,
        confirmReplace: {
          what: 'free trial',
          current: 'This organization has a free trial (no auto-pay) ending 2099-02-27. Replacing it uses up the organization’s one free trial: it can’t start another.',
          question: 'Replace the free trial with Organization Pro until 2099-01-31?',
          warning: 'The new end date (2099-01-31) is earlier than the current one (2099-02-27). The organization will lose access sooner.',
        },
      })
      .mockResolvedValueOnce({ ok: true, message: 'The free trial was replaced: Organization Pro until 2099-01-31. It ends by itself; no payment or auto-pay was set up.' })
    render(<AdminOrganizationProGrant companyId={companyId} />)

    fireEvent.change(screen.getByLabelText('Until'), { target: { value: '2099-01-31' } })
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Placeholder pilot agreement' } })
    fireEvent.click(screen.getByRole('button', { name: 'Give Organization Pro' }))

    const confirm = await screen.findByRole('group', { name: 'Confirm replacing the free trial' })
    expect(confirm.textContent).toContain('This organization has a free trial (no auto-pay) ending 2099-02-27.')
    expect(confirm.textContent).toContain('it can’t start another.')
    const warning = screen.getByText('The new end date (2099-01-31) is earlier than the current one (2099-02-27). The organization will lose access sooner.')
    expect(warning.getAttribute('role')).toBe('alert')
    expect(mocks.giveOrganizationProUntil).toHaveBeenCalledTimes(1)

    await clickWhenEnabled('Yes, replace the free trial')
    expect(await screen.findByText(/The free trial was replaced/)).toBeTruthy()
    expect(mocks.giveOrganizationProUntil).toHaveBeenLastCalledWith({ companyId, until: '2099-01-31', reason: 'Placeholder pilot agreement', replaceFreePlan: true })
  })

  it('shows the auto-pay trial message and no confirm step', async () => {
    mocks.giveOrganizationProUntil.mockResolvedValue({
      ok: false,
      warning: true,
      error: 'This organization has a trial with auto-pay. They must turn off auto-pay first, or they will be charged.',
    })
    render(<AdminOrganizationProGrant companyId={companyId} />)

    fireEvent.change(screen.getByLabelText('Until'), { target: { value: '2099-01-31' } })
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Placeholder pilot agreement' } })
    fireEvent.click(screen.getByRole('button', { name: 'Give Organization Pro' }))

    const message = await screen.findByText('This organization has a trial with auto-pay. They must turn off auto-pay first, or they will be charged.')
    expect(message.getAttribute('role')).toBe('alert')
    expect(screen.queryByRole('group')).toBeNull()
  })

  it('shows that a cancelled auto-pay was checked with Cashfree before the confirm', async () => {
    mocks.giveOrganizationProUntil.mockResolvedValueOnce({
      ok: false,
      confirmReplace: {
        what: 'free trial',
        current: 'This organization has a free trial ending 2099-02-27. Its auto-pay was cancelled and Cashfree shows no payment waiting. Replacing it uses up the organization’s one free trial: it can’t start another.',
        question: 'Replace the free trial with Organization Pro until 2099-03-31?',
        warning: null,
      },
    })
    render(<AdminOrganizationProGrant companyId={companyId} />)

    fireEvent.change(screen.getByLabelText('Until'), { target: { value: '2099-03-31' } })
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Placeholder pilot agreement' } })
    fireEvent.click(screen.getByRole('button', { name: 'Give Organization Pro' }))

    const confirm = await screen.findByRole('group', { name: 'Confirm replacing the free trial' })
    expect(confirm.textContent).toContain('Its auto-pay was cancelled and Cashfree shows no payment waiting.')
    expect(screen.getByRole('button', { name: 'Yes, replace the free trial' })).toBeTruthy()
  })

  it('shows the payment-waiting and could-not-check messages with no confirm step', async () => {
    for (const error of [
      'Cashfree shows a payment still waiting on this cancelled auto-pay. Wait until it clears, then try again.',
      'We couldn’t check with Cashfree that no payment is waiting on this cancelled auto-pay, so nothing was changed. Try again in a few minutes.',
    ]) {
      mocks.giveOrganizationProUntil.mockResolvedValueOnce({ ok: false, warning: true, error })
      render(<AdminOrganizationProGrant companyId={companyId} />)
      fireEvent.change(screen.getByLabelText('Until'), { target: { value: '2099-03-31' } })
      fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Placeholder pilot agreement' } })
      fireEvent.click(screen.getByRole('button', { name: 'Give Organization Pro' }))
      const message = await screen.findByText(error)
      expect(message.getAttribute('role')).toBe('alert')
      expect(screen.queryByRole('group')).toBeNull()
      cleanup()
    }
  })

  it('shows that an unfinished auto-pay setup was checked with Cashfree before the confirm', async () => {
    mocks.giveOrganizationProUntil.mockResolvedValueOnce({
      ok: false,
      confirmReplace: {
        what: 'free trial',
        current: 'This organization has a free trial ending 2099-02-27. An auto-pay setup was started and not finished; Cashfree shows it has ended with no payment waiting. Replacing it uses up the organization’s one free trial: it can’t start another.',
        question: 'Replace the free trial with Organization Pro until 2099-03-31?',
        warning: null,
      },
    })
    render(<AdminOrganizationProGrant companyId={companyId} />)

    fireEvent.change(screen.getByLabelText('Until'), { target: { value: '2099-03-31' } })
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Placeholder pilot agreement' } })
    fireEvent.click(screen.getByRole('button', { name: 'Give Organization Pro' }))

    const confirm = await screen.findByRole('group', { name: 'Confirm replacing the free trial' })
    expect(confirm.textContent).toContain('An auto-pay setup was started and not finished; Cashfree shows it has ended with no payment waiting.')
    expect(screen.getByRole('button', { name: 'Yes, replace the free trial' })).toBeTruthy()
  })

  it('shows the still-waiting setup messages (with the expiry when known) with no confirm step and no link', async () => {
    for (const error of [
      'An auto-pay setup was started and not finished. It is still waiting at Cashfree. Try again after it expires. It expires on 2099-01-05.',
      'An auto-pay setup was started and not finished. It is still waiting at Cashfree. Try again after it expires.',
      'We couldn’t check with Cashfree whether the unfinished auto-pay setup has ended, so nothing was changed. Try again in a few minutes.',
    ]) {
      mocks.giveOrganizationProUntil.mockResolvedValueOnce({ ok: false, warning: true, error })
      render(<AdminOrganizationProGrant companyId={companyId} />)
      fireEvent.change(screen.getByLabelText('Until'), { target: { value: '2099-03-31' } })
      fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Placeholder pilot agreement' } })
      fireEvent.click(screen.getByRole('button', { name: 'Give Organization Pro' }))
      const message = await screen.findByText(error)
      expect(message.getAttribute('role')).toBe('alert')
      expect(screen.queryByRole('group')).toBeNull()
      expect(screen.queryByRole('link')).toBeNull()
      cleanup()
    }
  })
})
