/** Opportunities, phase 1: choices and limits, safe to import from client and server code. */

export const OPPORTUNITY_TYPES = ['franchise', 'partnership', 'dealership', 'other'] as const
export type OpportunityType = (typeof OPPORTUNITY_TYPES)[number]
export const OPPORTUNITY_TYPE_LABELS: Record<OpportunityType, string> = {
  franchise: 'Franchise',
  partnership: 'Partnership',
  dealership: 'Dealership or distribution',
  other: 'Other business opportunity',
}

export const OPPORTUNITY_SECTORS = [
  'Ship supply and chandling',
  'Ship management and crewing',
  'Maritime training',
  'Marine equipment and spares',
  'Marine technology and software',
  'Ship repair and maintenance',
  'Logistics and freight',
  'Ports and terminals',
  'Travel and accommodation',
  'Food and beverages',
  'Health and wellness',
  'Education',
  'Retail',
  'Other',
] as const

export const LISTING_STATUSES = ['draft', 'submitted', 'changes_requested', 'rejected', 'approved', 'paused', 'expired', 'closed', 'taken_down'] as const
export type ListingStatus = (typeof LISTING_STATUSES)[number]

export const LISTING_TERMS = [3, 6] as const
export type ListingTerm = (typeof LISTING_TERMS)[number]

export const INTEREST_STATUSES = ['waiting', 'accepted', 'declined', 'withdrawn'] as const
export type InterestStatus = (typeof INTEREST_STATUSES)[number]

export const REPORT_REASONS = ['misleading', 'asks_for_shares', 'scam', 'not_the_business', 'other'] as const
export type OpportunityReportReason = (typeof REPORT_REASONS)[number]

export const REVIEW_CHECKS = ['registration', 'identity', 'documents', 'notPublicOffer'] as const
export type ReviewCheck = (typeof REVIEW_CHECKS)[number]

export const LIMITS = {
  title: 120,
  summary: 300,
  region: 60,
  regions: 20,
  longText: 3000,
  moneyNote: 1000,
  /** Whole rupees. Far above any real listing; keeps every sum exact in JavaScript. */
  money: 100_000_000_000,
  registrationType: 60,
  registrationNumber: 40,
  documents: 3,
  documentBytes: 10 * 1024 * 1024,
  interestNote: 500,
  interestsPerDay: 10,
  /** Days a member waits after a decline before asking about the same listing again. */
  askAgainDays: 30,
  /** Listings an organization can have that are not closed or taken down. */
  listingsPerOrganization: 20,
  reason: 1000,
  reportDetails: 1000,
} as const

/** "Money asked" filter: up to this many rupees to start. */
export const MONEY_FILTERS = [500_000, 1_000_000, 2_500_000, 5_000_000, 10_000_000] as const

const LAKH = 100_000
const CRORE = 10_000_000

export function formatRupees(amount: number) {
  return `₹${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(amount)}`
}

/** ₹5 lakh, ₹1 crore: the short form for filters. */
export function shortRupees(amount: number) {
  if (amount >= CRORE && amount % CRORE === 0) return `₹${amount / CRORE} crore`
  if (amount >= LAKH && amount % LAKH === 0) return `₹${amount / LAKH} lakh`
  return formatRupees(amount)
}

/** "₹5,00,000 to ₹8,00,000", "From ₹…", "Up to ₹…", or null when neither side is given. */
export function rupeeRange(from: number | null, to: number | null) {
  if (from === null && to === null) return null
  if (from !== null && to !== null) return from === to ? formatRupees(from) : `${formatRupees(from)} to ${formatRupees(to)}`
  return from !== null ? `From ${formatRupees(from)}` : `Up to ${formatRupees(to!)}`
}
