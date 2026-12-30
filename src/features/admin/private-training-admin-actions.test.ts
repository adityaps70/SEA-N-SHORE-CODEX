import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireAwsUser: vi.fn(),
  adminActionMfaMissing: vi.fn(),
  switchOn: vi.fn(),
  update: vi.fn(),
  switchOff: vi.fn(),
  grantOrganizationProUntil: vi.fn(),
  checkAutoPayStatus: vi.fn(),
}))

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/features/auth/aws-queries', () => ({ requireAwsUser: mocks.requireAwsUser }))
vi.mock('./mfa-gate', () => ({ ADMIN_MFA_REQUIRED_MESSAGE: 'Set up two-step sign-in first.', adminActionMfaMissing: mocks.adminActionMfaMissing }))
vi.mock('./membership-repository', () => ({ adminMembershipRepository: { grantOrganizationProUntil: mocks.grantOrganizationProUntil } }))
vi.mock('@/features/learning/company-training/private-training-admin-repository', async () => {
  const actual = await vi.importActual<typeof import('@/features/learning/company-training/private-training-admin-repository')>('@/features/learning/company-training/private-training-admin-repository')
  return {
    PrivateTrainingAdminError: actual.PrivateTrainingAdminError,
    privateTrainingAdminRepository: { switchOn: mocks.switchOn, update: mocks.update, switchOff: mocks.switchOff },
  }
})
vi.mock('@/lib/db/client', () => ({ query: vi.fn(), withTransaction: vi.fn() }))
vi.mock('./auto-pay-status-check', () => ({ checkAutoPayStatus: mocks.checkAutoPayStatus }))

import { giveOrganizationProUntil, savePrivateTraining, switchOffPrivateTraining } from './private-training-admin-actions'
import { PrivateTrainingAdminError } from '@/features/learning/company-training/private-training-admin-repository'
import { indiaToday } from '@/features/learning/company-training/private-training-admin-rules'

/** Admin › Organizations › Private training and "Give Organization Pro until <date>": validation and refusals. */
const companyId = '44444444-4444-4444-8444-444444444444'
const later = indiaToday(new Date(Date.now() + 40 * 86_400_000))
const form = { staffLimit: '120', videoHoursLimit: '30', activeCourseLimit: '40', dailyInviteLimit: '300', endsOn: later }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requireAwsUser.mockResolvedValue({ id: 'admin-1' })
  mocks.adminActionMfaMissing.mockResolvedValue(false)
  mocks.switchOn.mockResolvedValue({ changed: true })
  mocks.update.mockResolvedValue({ changed: true })
  mocks.switchOff.mockResolvedValue({ changed: true })
})

describe('savePrivateTraining', () => {
  it('refuses a switch-on without the staff limit, video hours and end date, before touching anything', async () => {
    const result = await savePrivateTraining(companyId, 'switch_on', { ...form, staffLimit: '', videoHoursLimit: '', endsOn: '' })
    expect(result).toEqual({
      ok: false,
      error: 'Check the highlighted fields.',
      fieldErrors: { staffLimit: 'Enter the staff limit.', videoHoursLimit: 'Enter the video hours limit.', endsOn: 'Enter the end date.' },
    })
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
    expect(mocks.switchOn).not.toHaveBeenCalled()
  })

  it('refuses a daily invitation limit over 500', async () => {
    const result = await savePrivateTraining(companyId, 'update', { ...form, dailyInviteLimit: '600' })
    expect(result).toMatchObject({ ok: false, fieldErrors: { dailyInviteLimit: 'The daily invitation limit must be between 1 and 500.' } })
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('switches on with the numbers entered, after the admin second-factor check', async () => {
    await expect(savePrivateTraining(companyId, 'switch_on', form)).resolves.toEqual({ ok: true, message: 'Private training is on for this organization.' })
    expect(mocks.adminActionMfaMissing).toHaveBeenCalledWith('admin-1')
    expect(mocks.switchOn).toHaveBeenCalledWith('admin-1', companyId, { staffLimit: 120, videoHoursLimit: 30, activeCourseLimit: 40, dailyInviteLimit: 300, endsOn: later })
  })

  it('needs the admin second factor', async () => {
    mocks.adminActionMfaMissing.mockResolvedValue(true)
    await expect(savePrivateTraining(companyId, 'switch_on', form)).resolves.toEqual({ ok: false, error: 'Set up two-step sign-in first.' })
    expect(mocks.switchOn).not.toHaveBeenCalled()
  })

  it('turns repository refusals into plain messages', async () => {
    mocks.switchOn.mockRejectedValue(new PrivateTrainingAdminError('admin_forbidden'))
    await expect(savePrivateTraining(companyId, 'switch_on', form)).resolves.toEqual({ ok: false, error: 'Only Sea N Shore administrators can change private training.' })
    mocks.switchOff.mockRejectedValue(new PrivateTrainingAdminError('private_training_not_on'))
    await expect(switchOffPrivateTraining(companyId)).resolves.toEqual({ ok: false, error: 'Private training is not on for this organization. Reload the page.' })
  })
})

describe('giveOrganizationProUntil', () => {
  it('warns and changes nothing when the organization already pays', async () => {
    mocks.grantOrganizationProUntil.mockResolvedValue({ changed: false, reason: 'paid_plan' })
    await expect(giveOrganizationProUntil({ companyId, until: later, reason: 'Placeholder pilot agreement' })).resolves.toEqual({
      ok: false,
      warning: true,
      error: 'This organization already pays for a plan. Nothing was changed.',
    })
  })

  it('needs a future date and a reason', async () => {
    await expect(giveOrganizationProUntil({ companyId, until: indiaToday(), reason: 'Placeholder pilot agreement' })).resolves.toEqual({ ok: false, error: 'The end date must be after today.' })
    await expect(giveOrganizationProUntil({ companyId, until: later, reason: '  ' })).resolves.toEqual({ ok: false, error: 'Add a clear reason for giving Organization Pro.' })
    expect(mocks.grantOrganizationProUntil).not.toHaveBeenCalled()
  })

  it('gives Organization Pro until the date', async () => {
    mocks.grantOrganizationProUntil.mockResolvedValue({ changed: true, until: later, expiresAt: 'x', granted: [], kept: [], replacedFreePlan: null })
    await expect(giveOrganizationProUntil({ companyId, until: later, reason: 'Placeholder pilot agreement' })).resolves.toMatchObject({ ok: true })
    expect(mocks.grantOrganizationProUntil).toHaveBeenCalledWith('admin-1', { companyId, until: later, reason: 'Placeholder pilot agreement', replaceFreePlan: false }, { checkAutoPayStatus: mocks.checkAutoPayStatus })
  })

  it('asks to confirm before replacing a free plan the team gave, and says what is there now', async () => {
    mocks.grantOrganizationProUntil.mockResolvedValue({
      changed: false, reason: 'confirm_replace', newEndsAt: 'x', endsSooner: false,
      freePlan: { plan: true, grants: 0, endsAt: null, trialEndsAt: null, trialAutoPayCancelled: false, currentEndsAt: null },
    })
    await expect(giveOrganizationProUntil({ companyId, until: later, reason: 'Placeholder pilot agreement' })).resolves.toEqual({
      ok: false,
      confirmReplace: {
        what: 'free plan',
        current: 'This organization has a free plan given by the Sea N Shore team: Organization Pro, no end date.',
        question: `Replace the free plan with Organization Pro until ${later}?`,
        warning: null,
      },
    })

    mocks.grantOrganizationProUntil.mockResolvedValue({
      changed: false, reason: 'confirm_replace', newEndsAt: 'x', endsSooner: false,
      freePlan: { plan: false, grants: 3, endsAt: '2099-03-31T18:30:00.000Z', trialEndsAt: null, trialAutoPayCancelled: false, currentEndsAt: '2099-03-31T18:30:00.000Z' },
    })
    const grants = await giveOrganizationProUntil({ companyId, until: later, reason: 'Placeholder pilot agreement' })
    expect(grants).toMatchObject({ confirmReplace: { current: 'This organization has a free plan given by the Sea N Shore team: 3 free abilities, until 2099-03-31.' } })
  })

  it('asks to confirm before replacing a free trial with no auto-pay, with its end date and that the trial is then used', async () => {
    mocks.grantOrganizationProUntil.mockResolvedValue({
      changed: false, reason: 'confirm_replace', newEndsAt: 'x', endsSooner: false,
      freePlan: { plan: false, grants: 0, endsAt: null, trialEndsAt: '2099-02-27T18:30:00.000Z', trialAutoPayCancelled: false, currentEndsAt: '2099-02-27T18:30:00.000Z' },
    })
    await expect(giveOrganizationProUntil({ companyId, until: later, reason: 'Placeholder pilot agreement' })).resolves.toEqual({
      ok: false,
      confirmReplace: {
        what: 'free trial',
        current: 'This organization has a free trial (no auto-pay) ending 2099-02-27. Replacing it uses up the organization’s one free trial: it can’t start another.',
        question: `Replace the free trial with Organization Pro until ${later}?`,
        warning: null,
      },
    })
  })

  it('warns before the confirm when the new end date is earlier than the current one, and never for a free plan with no end', async () => {
    mocks.grantOrganizationProUntil.mockResolvedValue({
      changed: false, reason: 'confirm_replace', newEndsAt: 'x', endsSooner: true,
      freePlan: { plan: false, grants: 0, endsAt: null, trialEndsAt: '2099-02-27T18:30:00.000Z', trialAutoPayCancelled: false, currentEndsAt: '2099-02-27T18:30:00.000Z' },
    })
    const sooner = await giveOrganizationProUntil({ companyId, until: later, reason: 'Placeholder pilot agreement' })
    expect(sooner).toMatchObject({
      confirmReplace: { warning: `The new end date (${later}) is earlier than the current one (2099-02-27). The organization will lose access sooner.` },
    })

    mocks.grantOrganizationProUntil.mockResolvedValue({
      changed: false, reason: 'confirm_replace', newEndsAt: 'x', endsSooner: false,
      freePlan: { plan: true, grants: 2, endsAt: null, trialEndsAt: null, trialAutoPayCancelled: false, currentEndsAt: null },
    })
    expect(await giveOrganizationProUntil({ companyId, until: later, reason: 'Placeholder pilot agreement' })).toMatchObject({ confirmReplace: { warning: null } })
  })

  it('refuses a trial with auto-pay with the exact message, also when the confirm is sent', async () => {
    mocks.grantOrganizationProUntil.mockResolvedValue({ changed: false, reason: 'trial_auto_pay' })
    for (const replaceFreePlan of [undefined, true]) {
      await expect(giveOrganizationProUntil({ companyId, until: later, reason: 'Placeholder pilot agreement', replaceFreePlan })).resolves.toEqual({
        ok: false,
        warning: true,
        error: 'This organization has a trial with auto-pay. They must turn off auto-pay first, or they will be charged.',
      })
    }
  })

  it('passes the confirm on only when it is exactly true', async () => {
    mocks.grantOrganizationProUntil.mockResolvedValue({
      changed: false, reason: 'confirm_replace', newEndsAt: 'x', endsSooner: false,
      freePlan: { plan: true, grants: 0, endsAt: null, trialEndsAt: null, trialAutoPayCancelled: false, currentEndsAt: null },
    })
    await giveOrganizationProUntil({ companyId, until: later, reason: 'Placeholder pilot agreement', replaceFreePlan: 'yes' as unknown as boolean })
    expect(mocks.grantOrganizationProUntil).toHaveBeenLastCalledWith('admin-1', expect.objectContaining({ replaceFreePlan: false }), { checkAutoPayStatus: mocks.checkAutoPayStatus })

    mocks.grantOrganizationProUntil.mockResolvedValue({
      changed: true, until: later, expiresAt: 'x', granted: [], kept: [], replacedFreePlan: { plan: true, grants: 0, endsAt: null, trialEndsAt: null, trialAutoPayCancelled: false, currentEndsAt: null },
    })
    await expect(giveOrganizationProUntil({ companyId, until: later, reason: 'Placeholder pilot agreement', replaceFreePlan: true })).resolves.toEqual({
      ok: true,
      message: `The free plan was replaced: Organization Pro until ${later}. It ends by itself; no payment or auto-pay was set up.`,
    })
    expect(mocks.grantOrganizationProUntil).toHaveBeenLastCalledWith('admin-1', { companyId, until: later, reason: 'Placeholder pilot agreement', replaceFreePlan: true }, { checkAutoPayStatus: mocks.checkAutoPayStatus })
  })

  it('says the free trial was replaced', async () => {
    mocks.grantOrganizationProUntil.mockResolvedValue({
      changed: true, until: later, expiresAt: 'x', granted: [], kept: [],
      replacedFreePlan: { plan: false, grants: 0, endsAt: null, trialEndsAt: '2099-02-27T18:30:00.000Z', trialAutoPayCancelled: false, currentEndsAt: '2099-02-27T18:30:00.000Z' },
    })
    await expect(giveOrganizationProUntil({ companyId, until: later, reason: 'Placeholder pilot agreement', replaceFreePlan: true })).resolves.toEqual({
      ok: true,
      message: `The free trial was replaced: Organization Pro until ${later}. It ends by itself; no payment or auto-pay was set up.`,
    })
  })

  it('says the cancelled auto-pay was checked with Cashfree in the confirm step', async () => {
    mocks.grantOrganizationProUntil.mockResolvedValue({
      changed: false, reason: 'confirm_replace', newEndsAt: 'x', endsSooner: false,
      freePlan: { plan: false, grants: 0, endsAt: null, trialEndsAt: '2099-02-27T18:30:00.000Z', trialAutoPayCancelled: true, currentEndsAt: '2099-02-27T18:30:00.000Z' },
    })
    await expect(giveOrganizationProUntil({ companyId, until: later, reason: 'Placeholder pilot agreement' })).resolves.toEqual({
      ok: false,
      confirmReplace: {
        what: 'free trial',
        current: 'This organization has a free trial ending 2099-02-27. Its auto-pay was cancelled and Cashfree shows no payment waiting. Replacing it uses up the organization’s one free trial: it can’t start another.',
        question: `Replace the free trial with Organization Pro until ${later}?`,
        warning: null,
      },
    })
  })

  it('blocks a cancelled auto-pay with a payment waiting, or when Cashfree could not be checked, with or without the confirm', async () => {
    for (const replaceFreePlan of [undefined, true]) {
      mocks.grantOrganizationProUntil.mockResolvedValue({ changed: false, reason: 'auto_pay_payment_waiting', setup: 'cancelled' })
      await expect(giveOrganizationProUntil({ companyId, until: later, reason: 'Placeholder pilot agreement', replaceFreePlan })).resolves.toEqual({
        ok: false,
        warning: true,
        error: 'Cashfree shows a payment still waiting on this cancelled auto-pay. Wait until it clears, then try again.',
      })
      mocks.grantOrganizationProUntil.mockResolvedValue({ changed: false, reason: 'auto_pay_unchecked', setup: 'cancelled' })
      await expect(giveOrganizationProUntil({ companyId, until: later, reason: 'Placeholder pilot agreement', replaceFreePlan })).resolves.toEqual({
        ok: false,
        warning: true,
        error: 'We couldn’t check with Cashfree that no payment is waiting on this cancelled auto-pay, so nothing was changed. Try again in a few minutes.',
      })
    }
  })

  it('says the unfinished auto-pay setup was checked with Cashfree in the confirm step', async () => {
    mocks.grantOrganizationProUntil.mockResolvedValue({
      changed: false, reason: 'confirm_replace', newEndsAt: 'x', endsSooner: false,
      freePlan: { plan: false, grants: 0, endsAt: null, trialEndsAt: '2099-02-27T18:30:00.000Z', trialAutoPayCancelled: false, trialSetupEnded: true, currentEndsAt: '2099-02-27T18:30:00.000Z' },
    })
    await expect(giveOrganizationProUntil({ companyId, until: later, reason: 'Placeholder pilot agreement' })).resolves.toEqual({
      ok: false,
      confirmReplace: {
        what: 'free trial',
        current: 'This organization has a free trial ending 2099-02-27. An auto-pay setup was started and not finished; Cashfree shows it has ended with no payment waiting. Replacing it uses up the organization’s one free trial: it can’t start another.',
        question: `Replace the free trial with Organization Pro until ${later}?`,
        warning: null,
      },
    })
  })

  it('blocks an unfinished auto-pay setup still waiting at Cashfree, with its expiry when known, with or without the confirm', async () => {
    for (const replaceFreePlan of [undefined, true]) {
      mocks.grantOrganizationProUntil.mockResolvedValue({ changed: false, reason: 'auto_pay_setup_pending', expiresAt: '2099-01-05T10:00:00.000Z' })
      await expect(giveOrganizationProUntil({ companyId, until: later, reason: 'Placeholder pilot agreement', replaceFreePlan })).resolves.toEqual({
        ok: false,
        warning: true,
        error: 'An auto-pay setup was started and not finished. It is still waiting at Cashfree. Try again after it expires. It expires on 2099-01-05.',
      })
      mocks.grantOrganizationProUntil.mockResolvedValue({ changed: false, reason: 'auto_pay_setup_pending', expiresAt: null })
      await expect(giveOrganizationProUntil({ companyId, until: later, reason: 'Placeholder pilot agreement', replaceFreePlan })).resolves.toEqual({
        ok: false,
        warning: true,
        error: 'An auto-pay setup was started and not finished. It is still waiting at Cashfree. Try again after it expires.',
      })
      mocks.grantOrganizationProUntil.mockResolvedValue({ changed: false, reason: 'auto_pay_unchecked', setup: 'unfinished' })
      await expect(giveOrganizationProUntil({ companyId, until: later, reason: 'Placeholder pilot agreement', replaceFreePlan })).resolves.toEqual({
        ok: false,
        warning: true,
        error: 'We couldn’t check with Cashfree whether the unfinished auto-pay setup has ended, so nothing was changed. Try again in a few minutes.',
      })
      mocks.grantOrganizationProUntil.mockResolvedValue({ changed: false, reason: 'auto_pay_payment_waiting', setup: 'unfinished' })
      await expect(giveOrganizationProUntil({ companyId, until: later, reason: 'Placeholder pilot agreement', replaceFreePlan })).resolves.toEqual({
        ok: false,
        warning: true,
        error: 'Cashfree shows a payment still waiting on this unfinished auto-pay setup. Wait until it clears, then try again.',
      })
    }
  })

  it('still warns and changes nothing for a paying organization when the confirm is sent', async () => {
    mocks.grantOrganizationProUntil.mockResolvedValue({ changed: false, reason: 'paid_plan' })
    await expect(giveOrganizationProUntil({ companyId, until: later, reason: 'Placeholder pilot agreement', replaceFreePlan: true })).resolves.toEqual({
      ok: false,
      warning: true,
      error: 'This organization already pays for a plan. Nothing was changed.',
    })
  })
})

describe('Give Organization Pro never reaches payment code', () => {
  it('imports nothing from billing, payments or the payment provider, and writes only grants and the audit', async () => {
    const { readFileSync } = await import('node:fs')
    for (const file of ['src/features/admin/private-training-admin-actions.ts', 'src/features/admin/membership-repository.ts']) {
      const source = readFileSync(file, 'utf8')
      expect(source, file).not.toMatch(/from '@\/features\/(billing|payments)|cashfree/i)
    }
    const repository = readFileSync('src/features/admin/membership-repository.ts', 'utf8')
    const body = repository.slice(repository.indexOf('async function grantOrganizationProUntil'), repository.indexOf('async function revokeEntitlement'))
    expect(body).not.toMatch(/insert into public\.(account_subscriptions|subscription_checkouts|subscription_payments|plan_trials)/)
    expect(body).not.toMatch(/update public\.(subscription_checkouts|subscription_payments)/)
    // Owner, 29 Dec: replacing a free plan the team gave dates that plan's own row, and replacing a free trial with no
    // auto-pay ends that trial and its own access row. Owner, 30 Dec: a trial whose auto-pay was cancelled ends the same
    // way, with its mandate's own access row. Those are the only plan-row and trial writes, each pinned: an end only, on
    // a team-given row, a no-payment trial's 'trial' row, or the row of a mandate that is cancelled or ended; never
    // status or payment fields.
    const planRowWrites = [...body.matchAll(/update public\.account_subscriptions[\s\S]*?`/g)].map((match) => match[0])
    expect(planRowWrites).toHaveLength(3)
    const dated = planRowWrites.find((write) => write.includes('${TEAM_GIVEN_PLAN_ROW_SQL}'))!
    expect(dated).toMatch(/set current_period_ends_at = \$3, cancel_at_period_end = true, updated_at = now\(\)\s+where/)
    const trialRow = planRowWrites.find((write) => write.includes("billing_provider = 'trial'"))!
    expect(trialRow).toMatch(/set current_period_ends_at = now\(\), updated_at = now\(\)\s+where/)
    expect(trialRow).toMatch(/subscription\.status = 'trialing'\s+and subscription\.billing_provider = 'trial' and subscription\.provider_subscription_id = 'trial_' \|\| \$3::text`$/)
    const mandateRow = planRowWrites.find((write) => write !== dated && write !== trialRow)!
    expect(mandateRow).toMatch(/set current_period_ends_at = now\(\), updated_at = now\(\)\s+where/)
    expect(mandateRow).toMatch(/checkout\.status in \('cancelled', 'ended'\)\s+and checkout\.provider = subscription\.billing_provider and checkout\.provider_subscription_id = subscription\.provider_subscription_id\)`$/)
    for (const write of planRowWrites) {
      const set = write.slice(write.indexOf('set '), write.indexOf('where'))
      expect(set).not.toMatch(/status|billing_provider|provider_subscription_id|plan_code|company_id/)
    }
    const trialWrites = [...body.matchAll(/update public\.plan_trials[\s\S]*?`/g)].map((match) => match[0])
    expect(trialWrites).toHaveLength(1)
    expect(trialWrites[0]).toMatch(/set ends_at = now\(\), ended_at = now\(\), ended_reason = 'admin_ended', updated_at = now\(\)\s+where/)
    expect(trialWrites[0]).toMatch(/and \(trial\.checkout_id is null or exists \(\s+select 1 from public\.subscription_checkouts checkout where checkout\.id = trial\.checkout_id and checkout\.status in \('cancelled', 'ended'\)\)\)`$/)
    // No payment-provider code in the repository; the read-only check is passed in by the action.
    expect(repository).not.toMatch(/auto-pay-status-check/)
  })

  it('reaches the payment provider only through the one read-only check, pinned by name', async () => {
    const { readFileSync } = await import('node:fs')
    const action = readFileSync('src/features/admin/private-training-admin-actions.ts', 'utf8')
    expect([...action.matchAll(/^import .* from '(.+)'$/gm)].map((match) => match[1])).not.toContain('@/features/billing/cashfree-subscriptions')
    expect(action).toMatch(/^import \{ checkAutoPayStatus \} from '\.\/auto-pay-status-check'$/m)
    const check = readFileSync('src/features/admin/auto-pay-status-check.ts', 'utf8')
    const imports = [...check.matchAll(/^import (.*) from '(.+)'$/gm)].map((match) => [match[2], match[1]])
    expect(imports).toEqual([
      ['@/features/billing/cashfree-subscriptions', '{ createCashfreeSubscriptionsClient, type CashfreeSubscription, type CashfreeSubscriptionPayment }'],
      ['@/features/payments/cashfree-config', '{ loadCashfreeConfig, type CashfreeConfig }'],
      ['@/features/payments/cashfree-health', '{ cashfreeReportingFetch }'],
      ['./membership-policy', 'type { AutoPayCheckResult, AutoPaySetupKind, AutoPayStatus, AutoPayStatusCheck }'],
    ])
    // Only the two reads are called or handed on; nothing that creates, charges, cancels or refunds, and no SQL.
    const clientCalls = [...check.matchAll(/client\.(\w+)/g)].map((match) => match[1])
    expect(new Set(clientCalls)).toEqual(new Set(['getSubscription', 'listSubscriptionPayments']))
    expect(check).not.toMatch(/cancelSubscription|cancelSubscriptionPayment|raiseCharge|createSubscription|createPlan|refund|insert into|update public|delete from/i)
    // The team-given plan-row rule.
    const repository = readFileSync('src/features/admin/membership-repository.ts', 'utf8')
    expect(repository).toMatch(/TEAM_GIVEN_PLAN_ROW_SQL = `\(subscription\.status = 'active'\s+and \(subscription\.billing_provider is null or subscription\.billing_provider = 'manual'\)\s+and subscription\.provider_subscription_id is null\)`/)
  })
})
