import { ERROR_COPY, type OpportunityErrorCode } from './wording'

/** A refusal with plain words for the member (wording.ts). Anything else is a fault and reads as "failed". */
export class OpportunityError extends Error {
  constructor(readonly code: OpportunityErrorCode, readonly fieldErrors?: Record<string, string[]>) {
    super(`opportunity_${code}`)
    this.name = 'OpportunityError'
  }
}

export function refuse(code: OpportunityErrorCode, fieldErrors?: Record<string, string[]>): never {
  throw new OpportunityError(code, fieldErrors)
}

export type OpportunityFailure = { ok: false; error: string; code: OpportunityErrorCode; fieldErrors?: Record<string, string[]> }

/** What an action answers for a thrown error. Faults are logged by code only, never with a member's text. */
export function failureFrom(error: unknown, action: string): OpportunityFailure {
  if (error instanceof OpportunityError) {
    return { ok: false, code: error.code, error: ERROR_COPY[error.code], ...(error.fieldErrors ? { fieldErrors: error.fieldErrors } : {}) }
  }
  if (error instanceof Error && error.name === 'AwsAuthenticationRequiredError') return { ok: false, code: 'signed_out', error: ERROR_COPY.signed_out }
  console.error('[opportunities_action_failed]', { action, code: (error as { code?: string } | null)?.code ?? null })
  return { ok: false, code: 'failed', error: ERROR_COPY.failed }
}
