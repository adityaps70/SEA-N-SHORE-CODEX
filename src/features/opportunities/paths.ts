/** Addresses of the section, in one place. */
export const OPPORTUNITIES_PATH = '/opportunities'
export const MY_REQUESTS_PATH = '/opportunities/requests'
export const LIST_YOUR_BUSINESS_PATH = '/opportunities/list-your-business'
export const ADMIN_OPPORTUNITIES_PATH = '/admin/opportunities'
export const opportunityHref = (slug: string) => `/opportunities/${slug}`
export const organizationOpportunitiesHref = (organizationSlug: string) => `/organizations/${organizationSlug}/opportunities`
export const newListingHref = (organizationSlug: string) => `${organizationOpportunitiesHref(organizationSlug)}/new`
export const managedListingHref = (organizationSlug: string, opportunityId: string) => `/organizations/${organizationSlug}/opportunities/${opportunityId}`
/** The site's own support form, with the listing's name at the start of the message when there is one to name. */
export const supportFormHref = (listing?: string | null) => `/contact?${new URLSearchParams({ topic: 'other', ...(listing ? { listing } : {}) })}#contact-form`
export const opportunityDocumentHref = (documentId: string) => `/api/opportunities/documents/${documentId}`
