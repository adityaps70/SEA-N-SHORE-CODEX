/**
 * Organization closure (owner, 3 Dec; migration 0116). A platform administrator can close an organization: it is
 * hidden from every public listing, search and page, and its workspace is closed (members see a plain "closed"
 * state and every workspace action is refused). Nothing is deleted; admin views and the member's own billing,
 * payment, tax and export records still show it.
 *
 * These fragments need migration 0116 (companies.closed_at). Every public query that shows an organization, or
 * something published as one, filters with them.
 */

/** SQL: the organization row `alias` (a `public.companies` alias) is open, not closed. */
export function organizationOpenSql(alias: string) {
  return `${alias}.closed_at is null`
}

/**
 * SQL: the organization with id `companyIdExpression` is open. Also true when the expression is null (something
 * personal, published by a member and not by an organization) or names no organization.
 */
export function organizationIdOpenSql(companyIdExpression: string) {
  return `not exists (
    select 1 from public.companies closed_organization
    where closed_organization.id = ${companyIdExpression}
      and closed_organization.closed_at is not null
  )`
}

export const ORGANIZATION_CLOSED_MESSAGE = 'This organization has been closed, so nothing can be changed or published for it.'

/** Admin › Organizations › Close organization is refused while a Cashfree subscription is live (live-checkout-sql.ts). */
export const ORGANIZATION_LIVE_SUBSCRIPTION_MESSAGE =
  'This organization still has a live Cashfree subscription. Turn off auto-renew first, then close the organization once Cashfree shows the subscription as cancelled.'

/** Admin › Organizations › Close organization: the reason is required, short and plain. */
export const ORGANIZATION_CLOSURE_REASON_MAX = 500

export type OrganizationClosure = {
  closedAt: string
  reason: string | null
}

function iso(value: unknown) {
  if (value instanceof Date) return value.toISOString()
  return typeof value === 'string' && value ? value : null
}

/** The closure of a row that selected `closed_at` and `closed_reason`; null when the organization is open. */
export function organizationClosureFromRow(row: { closed_at?: unknown; closed_reason?: unknown }): OrganizationClosure | null {
  const closedAt = iso(row.closed_at)
  if (!closedAt) return null
  return { closedAt, reason: typeof row.closed_reason === 'string' && row.closed_reason.trim() ? row.closed_reason : null }
}
