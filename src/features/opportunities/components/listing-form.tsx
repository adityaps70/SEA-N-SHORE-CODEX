'use client'

import { useActionState, useEffect, useRef, useState, type ReactNode } from 'react'
import { FormErrorSummary, focusFirstFormError } from '@/components/ui/form-error-summary'
import { buttonClass } from '@/components/ui/interactive-styles'
import { submitWithoutReset } from '@/lib/forms/submit-without-reset'
import type { ListingFormState } from '../listing-actions'
import { LIMITS, OPPORTUNITY_SECTORS, OPPORTUNITY_TYPE_LABELS, OPPORTUNITY_TYPES } from '../options'
import { FIRST_REGISTRATION_KINDS, REGISTRATION_KINDS, registrationKind, type RegistrationKind } from '../registration'
import type { ListingContent } from '../schemas'
import { BUSINESS_COPY, FIELD_HINTS, FIELD_LABELS, MONEY_LABELS, NOT_AN_OFFER_CONFIRMATION, REGISTRATION_KIND_LABELS } from '../wording'
import { cardClass, fieldClass, textareaClass } from './styles'

type FieldName = Exclude<keyof typeof FIELD_LABELS, 'documents' | 'certificate'>
type Errors = Record<string, string[] | undefined>

function describedBy(name: string, error: string | undefined, hint: string | undefined) {
  return error ? `${name}-error` : hint ? `${name}-hint` : undefined
}

function Labelled({ name, label, error, hint, children }: { name: string; label: string; error?: string; hint?: string; children: ReactNode }) {
  return (
    <div className="grid content-start gap-1.5">
      <label htmlFor={name} className="text-sm font-semibold text-navy-950">{label}</label>
      {hint ? <p id={`${name}-hint`} className="text-sm leading-5 text-muted">{hint}</p> : null}
      {children}
      {error ? <p id={`${name}-error`} className="text-sm text-red-700">{error}</p> : null}
    </div>
  )
}

const MONEY_ROWS = [
  [MONEY_LABELS.joiningFee, 'joiningFeeFrom', 'joiningFeeTo'],
  [MONEY_LABELS.setupCost, 'setupCostFrom', 'setupCostTo'],
  [MONEY_LABELS.yearlyCost, 'yearlyCostFrom', 'yearlyCostTo'],
] as const

/**
 * The one listing form. A draft may be incomplete; "Send for review" saves it first, then checks that everything is
 * filled in. What was typed stays on screen after an error (submitWithoutReset).
 */
export function ListingForm({ action, content, everyRegistration, contacts, certificate, hasCertificate, documents, isDraft }: {
  action: (previous: ListingFormState, formData: FormData) => Promise<ListingFormState>
  content: ListingContent
  /** False until migration 0131 has run: only the CIN and the GST number can be saved. */
  everyRegistration: boolean
  contacts: Array<{ id: string; name: string }>
  /** The certificate and documents blocks: available once the draft is saved. */
  certificate: ReactNode
  hasCertificate: boolean
  documents: ReactNode
  /** False for a new listing: it is saved as a draft first. */
  isDraft: boolean
}) {
  const [state, formAction, pending] = useActionState<ListingFormState, FormData>(action, { status: 'idle' })
  const [kind, setKind] = useState<RegistrationKind>(() => registrationKind(content))
  const formRef = useRef<HTMLFormElement | null>(null)
  const failure = state.status === 'done' && !state.result.ok ? state.result : null
  const saved = state.status === 'done' && state.result.ok ? state.result.message : ''
  const errors: Errors = failure?.fieldErrors ?? {}
  const error = (name: FieldName) => errors[name]?.[0]

  useEffect(() => {
    if (failure) focusFirstFormError(formRef.current)
  }, [failure])

  const field = (name: FieldName, hint?: string) => ({
    id: name, name, 'aria-invalid': Boolean(error(name)), 'aria-describedby': describedBy(name, error(name), hint),
  })
  const longText = (name: 'trackRecord' | 'partnerGets' | 'earningsModel' | 'launchSteps') => (
    <Labelled name={name} label={FIELD_LABELS[name]} hint={FIELD_HINTS[name]} error={error(name)}>
      <textarea {...field(name, FIELD_HINTS[name])} rows={4} maxLength={LIMITS.longText} defaultValue={content[name]} className={textareaClass} />
    </Labelled>
  )

  const registrationInput = (name: 'cin' | 'llpin' | 'gstin' | 'registrationType' | 'registrationNumber', maxLength: number, hint?: string) => (
    <Labelled name={name} label={FIELD_LABELS[name]} hint={hint} error={error(name)}>
      <input {...field(name, hint)} type="text" autoComplete="off" autoCapitalize={name === 'registrationType' ? 'sentences' : 'characters'} spellCheck={false} maxLength={maxLength} defaultValue={content[name] ?? ''} className={fieldClass} />
    </Labelled>
  )
  /** Only the chosen registration is sent; the others keep what was typed, in case the choice changes back. */
  const registrationGroup = (value: RegistrationKind, children: ReactNode) => (
    <fieldset key={value} hidden={kind !== value} disabled={kind !== value} className="min-w-0">
      <legend className="sr-only">{REGISTRATION_KIND_LABELS[value]}</legend>
      <div className="grid gap-4 sm:grid-cols-2">{children}</div>
    </fieldset>
  )

  return (
    <form ref={formRef} action={formAction} onSubmit={(event) => submitWithoutReset(event, formAction)} noValidate className="space-y-4">
      {failure ? (
        <FormErrorSummary error={failure.fieldErrors ? null : failure.error} fieldErrors={failure.fieldErrors} fieldLabels={FIELD_LABELS} />
      ) : null}

      <section className={`${cardClass} grid gap-4`}>
        <h2 className="text-base font-bold text-navy-950">The opportunity</h2>
        <Labelled name="opportunityType" label={FIELD_LABELS.opportunityType} error={error('opportunityType')}>
          <select {...field('opportunityType')} defaultValue={content.opportunityType} className={fieldClass}>
            {OPPORTUNITY_TYPES.map((type) => <option key={type} value={type}>{OPPORTUNITY_TYPE_LABELS[type]}</option>)}
          </select>
        </Labelled>
        <Labelled name="title" label={FIELD_LABELS.title} error={error('title')}>
          <input {...field('title')} type="text" maxLength={LIMITS.title} defaultValue={content.title} autoComplete="off" className={fieldClass} />
        </Labelled>
        <Labelled name="summary" label={FIELD_LABELS.summary} hint={FIELD_HINTS.summary} error={error('summary')}>
          <textarea {...field('summary', FIELD_HINTS.summary)} rows={2} maxLength={LIMITS.summary} defaultValue={content.summary} className={textareaClass} />
        </Labelled>
        <Labelled name="sector" label={FIELD_LABELS.sector} error={error('sector')}>
          <select {...field('sector')} defaultValue={content.sector} className={fieldClass}>
            <option value="">Choose a sector</option>
            {OPPORTUNITY_SECTORS.map((sector) => <option key={sector} value={sector}>{sector}</option>)}
          </select>
        </Labelled>
        <Labelled name="regions" label={FIELD_LABELS.regions} hint={FIELD_HINTS.regions} error={error('regions')}>
          <textarea {...field('regions', FIELD_HINTS.regions)} rows={3} defaultValue={content.regions.join('\n')} className={textareaClass} />
        </Labelled>
      </section>

      <section className={`${cardClass} grid gap-4`}>
        <h2 className="text-base font-bold text-navy-950">Your business</h2>
        <Labelled name="contactProfileId" label={FIELD_LABELS.contactProfileId} hint={FIELD_HINTS.contactProfileId} error={error('contactProfileId')}>
          <select {...field('contactProfileId', FIELD_HINTS.contactProfileId)} defaultValue={contacts.some((entry) => entry.id === content.contactProfileId) ? content.contactProfileId ?? '' : ''} className={fieldClass}>
            <option value="">Choose a member</option>
            {contacts.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
          </select>
        </Labelled>
        {longText('trackRecord')}
        {longText('partnerGets')}
      </section>

      <section className={`${cardClass} grid gap-4`}>
        <div>
          <h2 className="text-base font-bold text-navy-950">Money asked</h2>
          <p className="mt-0.5 text-sm text-muted">{FIELD_HINTS.money}</p>
        </div>
        {MONEY_ROWS.map(([label, from, to]) => (
          <fieldset key={from}>
            <legend className="text-sm font-semibold text-navy-950">{label}</legend>
            <div className="mt-1.5 grid grid-cols-2 gap-3">
              {([['From', from], ['To', to]] as const).map(([side, name]) => (
                <div key={name}>
                  <label htmlFor={name} className="text-sm text-muted">{side}<span className="sr-only">, {label}</span></label>
                  <div className="relative mt-1">
                    <span aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-base text-muted">₹</span>
                    <input {...field(name)} type="text" inputMode="numeric" autoComplete="off" maxLength={20} defaultValue={content[name] === null ? '' : new Intl.NumberFormat('en-IN').format(content[name])} className={`${fieldClass} pl-8`} />
                  </div>
                  {error(name) ? <p id={`${name}-error`} className="mt-1 text-sm text-red-700">{error(name)}</p> : null}
                </div>
              ))}
            </div>
          </fieldset>
        ))}
        <Labelled name="moneyNote" label={FIELD_LABELS.moneyNote} error={error('moneyNote')}>
          <textarea {...field('moneyNote')} rows={2} maxLength={LIMITS.moneyNote} defaultValue={content.moneyNote} className={textareaClass} />
        </Labelled>
        {longText('earningsModel')}
        {longText('launchSteps')}
      </section>

      <section className={`${cardClass} grid gap-4`}>
        <div>
          <h2 className="text-base font-bold text-navy-950">Registration</h2>
          <p className="mt-0.5 text-sm text-muted">{FIELD_HINTS.registration}</p>
        </div>
        <Labelled name="registrationKind" label={FIELD_LABELS.registrationKind} error={error('registrationKind')}>
          <select {...field('registrationKind')} value={kind} onChange={(event) => setKind(event.target.value as RegistrationKind)} className={fieldClass}>
            {(everyRegistration ? REGISTRATION_KINDS : FIRST_REGISTRATION_KINDS).map((value) => <option key={value} value={value}>{REGISTRATION_KIND_LABELS[value]}</option>)}
          </select>
        </Labelled>
        {registrationGroup('cin', registrationInput('cin', 30))}
        {registrationGroup('gstin', registrationInput('gstin', 24))}
        {everyRegistration ? (
          <>
            {registrationGroup('llpin', registrationInput('llpin', 12))}
            {registrationGroup('other', (
              <>
                {registrationInput('registrationType', LIMITS.registrationType, FIELD_HINTS.registrationType)}
                {registrationInput('registrationNumber', LIMITS.registrationNumber, FIELD_HINTS.registrationNumber)}
              </>
            ))}
          </>
        ) : null}
        <div className="grid grid-cols-1 gap-3">
          <div>
            <h3 className="text-sm font-semibold text-navy-950">{FIELD_LABELS.certificate}</h3>
            <p className="mt-0.5 text-sm leading-5 text-muted">{FIELD_HINTS.certificate} {FIELD_HINTS.noIdentityPapers}</p>
          </div>
          {certificate}
          {errors.certificate && !hasCertificate ? <p className="text-sm text-red-700">{errors.certificate[0]}</p> : null}
        </div>
      </section>

      <section className={`${cardClass} grid gap-3`}>
        <div>
          <h2 className="text-base font-bold text-navy-950">{FIELD_LABELS.documents}</h2>
          <p className="mt-0.5 text-sm text-muted">{FIELD_HINTS.documents} {FIELD_HINTS.noIdentityPapers}</p>
        </div>
        {documents}
      </section>

      <section className={`${cardClass} grid gap-4`}>
        <div>
          <label className="flex cursor-pointer items-start gap-3 text-[15px] leading-6 text-navy-950">
            <input type="checkbox" {...field('notAnOfferConfirmed')} defaultChecked={content.notAnOfferConfirmed} className="mt-1 size-4 shrink-0 accent-ocean-700" />
            <span>{NOT_AN_OFFER_CONFIRMATION}</span>
          </label>
          {error('notAnOfferConfirmed') ? <p id="notAnOfferConfirmed-error" className="mt-1 text-sm text-red-700">{error('notAnOfferConfirmed')}</p> : null}
          <p className="mt-1 pl-7 text-sm text-muted">{BUSINESS_COPY.sharesRefused}</p>
        </div>
        {/* The place kept for a listing fee: phase 1 takes no payment and shows no amount. */}
        <div className="rounded-xl bg-mist-50 px-4 py-3">
          <h2 className="text-sm font-bold text-navy-950">{BUSINESS_COPY.feeTitle}</h2>
          <p className="mt-0.5 text-sm text-muted">{BUSINESS_COPY.feeText}</p>
        </div>
        <p role="status" aria-live="polite" className={saved ? 'text-sm font-semibold text-emerald-800' : 'sr-only'}>{saved}</p>
        <div className="flex flex-col gap-2 sm:flex-row">
          {isDraft ? (
            <>
              <button type="submit" name="intent" value="submit" disabled={pending} className={buttonClass({ size: 'md' })}>{pending ? 'Saving…' : 'Send for review'}</button>
              <button type="submit" name="intent" value="save" disabled={pending} className={buttonClass({ variant: 'secondary', size: 'md' })}>Save draft</button>
            </>
          ) : (
            <button type="submit" name="intent" value="save" disabled={pending} className={buttonClass({ size: 'md' })}>{pending ? 'Saving…' : 'Save draft and continue'}</button>
          )}
        </div>
      </section>
    </form>
  )
}
