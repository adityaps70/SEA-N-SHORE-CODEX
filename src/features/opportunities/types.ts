import type { InterestStatus, ListingStatus, ListingTerm, OpportunityReportReason } from './options'
import type { ListingContent } from './schemas'
import type { PublicListingContent } from './sql'

export type VersionState = 'draft' | 'submitted' | 'changes_requested' | 'approved' | 'rejected' | 'superseded'

export type ListingDocument = { id: string; fileName: string; sizeBytes: number; showToMembers: boolean }
/** The company's registration certificate: only reviewers open it. The organization's managers see its name. */
export type ListingCertificate = { id: string; fileName: string; sizeBytes: number }
export type DocumentKind = 'document' | 'certificate'

/** A version as its organization's managers and the reviewers see it. */
export type ListingVersion = {
  id: string
  number: number
  state: VersionState
  content: ListingContent
  contactName: string | null
  documents: ListingDocument[]
  certificate: ListingCertificate | null
  submittedAt: string | null
  reviewedAt: string | null
  reviewReason: string | null
  warnings: string[]
}

export type ManagedListing = {
  id: string
  companyId: string
  slug: string
  status: ListingStatus
  featured: boolean
  termMonths: ListingTerm | null
  publishedAt: string | null
  expiresAt: string | null
  /** Approved and not past its end date (paused or not): approving an edit keeps that date. */
  running: boolean
  takenDownReason: string | null
  /** The approved version's contact person is no longer an active member, so members can't see it. */
  hiddenContact: boolean
  /** The version being worked on or reviewed, if any. */
  working: ListingVersion | null
  live: ListingVersion | null
  /** The latest refused version when nothing newer is being worked on. */
  rejected: ListingVersion | null
}

export type ListingSummary = {
  id: string
  title: string
  status: ListingStatus
  /** State of an edit of a listing that is already approved. */
  editState: 'draft' | 'submitted' | 'changes_requested' | null
  expiresAt: string | null
  updatedAt: string
  views: number
  interested: number
  waiting: number
  accepted: number
  hiddenContact: boolean
}

export type InterestedMember = {
  id: string
  memberId: string
  name: string
  slug: string | null
  headline: string | null
  avatarPath: string | null
  note: string | null
  status: InterestStatus
  createdAt: string
  decidedAt: string | null
  /** Only for the person who accepted: the conversation is between the two of them. */
  conversationId: string | null
}

export type OpportunityCard = {
  id: string
  slug: string
  title: string
  summary: string
  sector: string
  opportunityType: ListingContent['opportunityType']
  regions: string[]
  company: { id: string; name: string; logoPath: string | null }
  featured: boolean
  joiningFeeFrom: number | null
  joiningFeeTo: number | null
  setupCostFrom: number | null
  setupCostTo: number | null
}

export type OpportunityDetail = PublicListingContent & {
  id: string
  slug: string
  featured: boolean
  company: { id: string; slug: string; name: string; logoPath: string | null }
  contact: { name: string; slug: string | null; headline: string | null; avatarPath: string | null }
  /** Only the documents the business marked "Show to members", and empty for a member who cannot apply (documentCount still counts them). */
  documents: Array<{ id: string; fileName: string; sizeBytes: number }>
  documentCount: number
  ownOrganization: boolean
  interest: { id: string; status: InterestStatus; conversationId: string | null } | null
  /** Set while the member waits after a decline: they can ask again after this moment. */
  askAgainAfter: string | null
  reported: boolean
}

export type MemberRequest = {
  id: string
  status: InterestStatus
  note: string | null
  createdAt: string
  decidedAt: string | null
  conversationId: string | null
  /** Null when the member's account is not active, or the listing is no longer visible. */
  listing: { title: string; slug: string; companyName: string } | null
}

export type ReviewQueueRow = {
  opportunityId: string
  versionId: string
  title: string
  companyName: string
  opportunityType: ListingContent['opportunityType']
  status: ListingStatus
  isEdit: boolean
  submittedAt: string | null
  expiresAt: string | null
  featured: boolean
  warnings: number
  openReports: number
}

export type OpportunityReport = { id: string; reason: OpportunityReportReason; details: string | null; reporterName: string; createdAt: string }

export type ReviewListing = {
  listing: ManagedListing
  company: { id: string; slug: string; name: string; verified: boolean; closed: boolean }
  submittedByName: string | null
  /** The contact person of the version under review: the reviewer checks their profile and role. Null: account gone. */
  contact: { name: string; slug: string | null; headline: string | null; role: string | null } | null
  reports: OpportunityReport[]
}
