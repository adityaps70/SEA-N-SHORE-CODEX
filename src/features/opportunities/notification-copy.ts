import { managedListingHref, MY_REQUESTS_PATH, organizationOpportunitiesHref } from './paths'
import { NOTIFICATION_COPY } from './wording'

const LISTING_NEWS = {
  opportunity_interest_received: NOTIFICATION_COPY.interestReceived,
  opportunity_listing_approved: NOTIFICATION_COPY.listingApproved,
  opportunity_changes_requested: NOTIFICATION_COPY.changesRequested,
  opportunity_listing_rejected: NOTIFICATION_COPY.listingRejected,
  opportunity_listing_taken_down: NOTIFICATION_COPY.listingTakenDown,
} as const

/** The words and the page of an Opportunities notification, or null for any other kind. */
export function opportunityNotification(row: { notification_type: string; details?: unknown; company_slug?: string | null }): { message: string; path: string } | null {
  if (row.notification_type === 'opportunity_interest_accepted') return { message: NOTIFICATION_COPY.interestAccepted, path: MY_REQUESTS_PATH }
  if (row.notification_type === 'opportunity_interest_declined') return { message: NOTIFICATION_COPY.interestDeclined, path: MY_REQUESTS_PATH }
  if (!Object.hasOwn(LISTING_NEWS, row.notification_type)) return null
  const details = (row.details && typeof row.details === 'object' ? row.details : {}) as { opportunityId?: unknown; title?: unknown }
  const title = typeof details.title === 'string' && details.title.trim() ? details.title.trim() : null
  const path = !row.company_slug
    ? '/organizations'
    : typeof details.opportunityId === 'string' ? managedListingHref(row.company_slug, details.opportunityId) : organizationOpportunitiesHref(row.company_slug)
  return { message: LISTING_NEWS[row.notification_type as keyof typeof LISTING_NEWS](title), path }
}
