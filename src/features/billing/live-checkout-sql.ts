/**
 * Organization closure (owner, 3 Dec): a subscription checkout (Cashfree mandate) that may still take money or come
 * back to life, so an organization that has one cannot be closed. The same rule the reconcile job uses to decide what
 * to re-read from Cashfree (subscription-repository listCheckoutsToReconcile):
 * - active, on hold or paused (a paused mandate can be resumed and charge again);
 * - created or waiting for approval in the last 7 days (the member or bank may still approve it);
 * - replaced by a newer mandate but not yet confirmed cancelled at Cashfree, in the last 60 days.
 * Cancelled, ended, failed and expired checkouts are fine. infra/aws/database/data-fixes/close_anchor_sandbox.sql
 * checks the same rule word for word (scripts/aws/organization-closure-migration.test.mjs).
 */
export function liveCashfreeCheckoutSql(alias: string) {
  return `(
    ${alias}.status in ('active', 'on_hold', 'paused')
    or (${alias}.status in ('created', 'pending_approval') and ${alias}.created_at > now() - interval '7 days')
    or (
      ${alias}.status = 'replaced'
      and coalesce(${alias}.provider_status, '') not in ('CANCELLED', 'CUSTOMER_CANCELLED', 'COMPLETED', 'EXPIRED', 'CARD_EXPIRED')
      and ${alias}.updated_at > now() - interval '60 days'
    )
  )`
}
