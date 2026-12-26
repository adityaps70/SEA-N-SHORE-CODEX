import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { YEARLY_PLAN_HREF, applyStepFor } from '../apply-step'
import { APPLY_COPY } from '../wording'
import { ApplyNeedsPlanButton } from './apply-needs-plan-button'

afterEach(() => cleanup())

type View = Parameters<typeof applyStepFor>[0]
const actions = { choosePlan: false, chooseStartsOn: null, cancelAutoRenew: false, switchToYearly: false, resumeAutoRenew: false, updatePaymentMethod: false }
const view = (extra: object) => ({ state: 'free', current: null, actions: { ...actions, choosePlan: true }, autoPayTrial: null, trial: { offer: { kind: 'no_payment' } }, ...extra }) as unknown as View

describe('“I’m interested” for a member who cannot apply yet', () => {
  it('opens an explanation with the button to the existing billing page', () => {
    render(<ApplyNeedsPlanButton {...applyStepFor(view({ state: 'active', current: { interval: 'month', paidUntil: '20 Jan 2027' }, actions: { ...actions, switchToYearly: true } }))} href={YEARLY_PLAN_HREF} />)
    fireEvent.click(screen.getByRole('button', { name: 'I’m interested' }))
    expect(screen.getByRole('dialog', { name: APPLY_COPY.title })).toBeInTheDocument()
    expect(screen.getByText(APPLY_COPY.rule)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Switch to yearly' })).toHaveAttribute('href', '/settings/billing?plan=creator_pro#creator-pro')
    expect(screen.queryByRole('button', { name: 'Send request' })).toBeNull()
  })

  it('says that a new plan starts with the free trial once that is the only offer (from 1 January)', () => {
    expect(applyStepFor(view({ trial: { offer: { kind: 'mandate' } } }))).toEqual(APPLY_COPY.steps.trialFirst)
    expect(applyStepFor(view({}))).toEqual(APPLY_COPY.steps.choose)
  })

  it('points to the plan page when a payment has failed', () => {
    expect(applyStepFor(view({ state: 'past_due', current: { interval: 'year', autoRenew: true }, actions }))).toEqual(APPLY_COPY.steps.other)
  })
})
