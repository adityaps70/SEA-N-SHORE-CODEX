import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Auto-pay free trials (PR 4): the page reads the plan_trials_2027 site setting on every request.
const settings = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/features/site-settings/repository', () => ({ siteSettingsRepository: { get: settings.get } }))

import RefundsPage from './page'

afterEach(() => cleanup())
beforeEach(() => {
  settings.get.mockReset()
  settings.get.mockRejectedValue(new Error('no database in tests'))
})

describe('/refunds', () => {
  it('covers every paid product with the stated rules', async () => {
    render(await RefundsPage())
    expect(screen.getByRole('heading', { level: 1, name: 'Refund & cancellation policy' })).toBeVisible()
    expect(screen.getByText('Last updated: 13 December 2026')).toBeVisible()

    expect(screen.getByRole('heading', { name: 'Paid event tickets' })).toBeVisible()
    expect(screen.getByText(/full refund if you ask at least 48 hours before the event starts/)).toBeVisible()
    expect(screen.getByText(/your ticket stays valid for the new date/)).toBeVisible()

    expect(screen.getByRole('heading', { name: 'Paid courses' })).toBeVisible()
    expect(screen.getByText(/within 7 days of purchase, you have completed less than 20% of the course and no certificate has been issued/)).toBeVisible()

    expect(screen.getByRole('heading', { name: /Creator Pro and Organization Pro/ })).toBeVisible()
    expect(screen.getByText('We do not refund partly used periods.')).toBeVisible()
    expect(screen.getByText('Charges made in error and duplicate charges are refunded in full.')).toBeVisible()
  })

  it('explains how to ask, the timeline, the gateway and the seller side', async () => {
    render(await RefundsPage())
    expect(screen.getByText(/processed within 5–7 working days to the original payment method/)).toBeVisible()
    expect(screen.getAllByText(/Cashfree Payments/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/Beaufort Marine Services LLP/).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('link', { name: 'info@beaufortmarine.in' })[0]).toHaveAttribute('href', 'mailto:info@beaufortmarine.in')
    expect(screen.getByRole('link', { name: 'Earnings' })).toHaveAttribute('href', '/settings/earnings')
    expect(screen.getByText(/If a payment failed, you have not been charged/)).toBeVisible()
  })
})

describe('/refunds free trials (auto-pay trials from 1 Jan 2027)', () => {
  const SETTINGS = { earlyAccessProfileIds: [], earlyAccessCompanyIds: [], testTrialDays: null, refundWindow48h: false, trialsOutsideIndia: false, merchantChargedTrials: false }
  const BASE = 'Free trials: cancel auto-renew at least 2 days before the trial end date shown when you started, and you pay nothing. Pro stays on until that date. The ₹1 check taken when you set up auto-pay is refunded automatically.'
  const WINDOW = ' If the first payment after a free trial was taken and you cancel auto-renew within 48 hours of it, write to us and we refund it in full. Otherwise that payment is treated like any other plan payment, so partly used periods are not refunded.'
  const END = ' Charges made in error are refunded in full.'

  it('adds the free-trial item to the plans list, without the 48-hour sentences while that switch is off', async () => {
    settings.get.mockResolvedValue(SETTINGS)
    render(await RefundsPage())

    const item = screen.getByTestId('refunds-free-trials')
    expect(item.textContent).toBe(BASE + END)
    expect(within(item).getByText('Free trials:').tagName).toBe('STRONG')
    const plans = screen.getByRole('heading', { name: /Creator Pro and Organization Pro/ }).closest('section')!
    expect(within(plans).getByTestId('refunds-free-trials')).toBe(item)
    expect(settings.get).toHaveBeenCalledWith('plan_trials_2027')
  })

  it('adds the 48-hour refund sentences while the switch is on', async () => {
    settings.get.mockResolvedValue({ ...SETTINGS, refundWindow48h: true })
    render(await RefundsPage())

    expect(screen.getByTestId('refunds-free-trials').textContent).toBe(BASE + WINDOW + END)
  })

  it('uses the defaults (switch off) when the setting cannot be read, and renders on every request', async () => {
    render(await RefundsPage())

    expect(screen.getByTestId('refunds-free-trials').textContent).toBe(BASE + END)
    const { dynamic } = await import('./page')
    expect(dynamic).toBe('force-dynamic')
  })
})
