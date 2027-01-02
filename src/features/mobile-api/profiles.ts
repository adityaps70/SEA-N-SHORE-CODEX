import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { ProfileLearningCertificate } from '@/features/learning/certificate-repository'
import type { NetworkProfile, RelationshipState } from '@/features/network/types'
import { accessRoleLabel } from '@/features/organizations/access-request-labels'
import { PUBLIC_COMPANY_LOGO_PREFIX } from '@/features/organizations/company-logo-path'
import type { ProfileOrganization } from '@/features/profiles/organization-link-repository'
import { profileNetworkPrivacyNote, type ProfileNetworkSummary } from '@/features/profiles/profile-network-links'
import { DEFAULT_CONNECTIONS_VISIBILITY, type ConnectionsVisibility } from '@/features/profiles/privacy-choices'
import type { createAwsProfileQueries } from '@/features/profiles/aws-queries'
import { profileIdentityLabel } from '@/features/profiles/profile-identity-label'
import { EXPERIENCE_TRACK_LABELS } from '@/features/profiles/profile-persona-rules'
import {
  credentialVerificationLabel,
  type ProfileCredentialRecord,
  type ProfileExperienceRecord,
  type ProfileExperienceTrack,
  type ProfilePortfolio,
} from '@/features/profiles/profile-portfolio-types'
import type { PublicProfile } from '@/features/profiles/types'
import { mobileError, mobileJson } from './http'
import { toMobileNetworkPerson, type MobileNetworkPerson } from './network'

/**
 * Mobile app (API v1): GET /api/mobile/v1/profiles/:slug, a member's profile read with the website's own code
 * (features/profiles), so it is missing exactly when the website's is: suspended, deleting or not yet onboarded
 * accounts, and either member having blocked the other. The website's public profile carries no contact details;
 * only the fields listed here leave the server.
 *
 * `experience` and `certificates` are the public profile page's Experience and Licences & Credentials sections
 * (/people/[slug]: ProfileCareerTimeline and ProfileCredentialWallet), read with the website's own portfolio query
 * (features/profiles/profile-portfolio-queries, getProfilePortfolioById) and in its order. Sea N Shore certificates
 * the member hid from their profile are left out, as on the website. Credential and certificate numbers are not sent.
 * The website has no separate Education section: training appears in Experience as "Training / education".
 *
 * GET /profiles/:slug → { profile, relationship, network }
 *   relationship (batch 3): the viewer's connection and follow state with this member, as the website's profile buttons
 *     show it (Connect, Pending, Accept, Connected; Follow/Following); null on the viewer's own profile. connectionId is
 *     what POST /network/actions takes to withdraw, accept, decline or remove.
 *   network (batch 3): the counts under the website's profile header (connections, followers, following) and whether
 *     the viewer may open the lists (the member's "Who can see my connections" choice); null if they can't be read,
 *     as the website then shows none.
 *   organizations (part B5): the page's Organizations section ("Owns or manages" / "Works at"): approved memberships of
 *     organizations Sea N Shore lists; [] when they cannot be read, as the website then shows none.
 *   similarPeople (part B5): "People similar to {name}", on someone else's profile only, 5 at most; [] while people
 *     suggestions (ranking) are off for the viewer, or when they cannot be read.
 *
 * The professional record (rank, currentVessel, sailingExperienceYears, vesselTypes, tradingAreas, availableFrom,
 * openToShoreCareer: the website's Maritime Experience card) is sent for Seafarer profiles and the viewer's own only;
 * on anyone else's profile those keys are null, [] or false, as the website shows no card there.
 */
export type MobileProfileOrganization = {
  slug: string
  name: string
  /** Absolute; a verified organization's public logo only (the others need the website's cookie), else null. */
  logoUrl: string | null
  verified: boolean
  /** The website's label for the member's role there, e.g. "Owner" or "Member / employee". */
  roleLabel: string
  relation: 'manages' | 'works_at'
}

export type MobileProfileRelationship = {
  following: boolean
  connection:
    | { kind: 'none'; connectionId: null }
    | { kind: 'incoming_pending' | 'outgoing_pending' | 'connected'; connectionId: string }
}

export type MobileProfileNetwork = {
  connections: number
  followers: number
  following: number
  isOwner: boolean
  canViewLists: boolean
  /** The member's own "Who can see my connections" choice (Settings › Privacy); null on someone else's profile. */
  visibility: ConnectionsVisibility | null
  /** The website's line under the counts, as that choice actually is (profileNetworkPrivacyNote). */
  note: string
}
export type MobileProfile = {
  id: string
  slug: string
  fullName: string
  /** Show the "Founding Member" badge next to the name (owner, 28 Dec 2026): lifetime plan holder, not hidden. */
  foundingMember: boolean
  /**
   * 25 Dec: the label under the profile photo on the website (its header's identity badge, profileIdentityLabel), e.g.
   * "Seafarer" or "Shore Professional"; on every profile, the member's own included.
   */
  memberType: string
  headline: string | null
  summary: string | null
  rank: string | null
  location: string | null
  avatarUrl: string | null
  coverUrl: string | null
  currentCompany: { name: string; organizationSlug: string | null } | null
  currentVessel: string | null
  sailingExperienceYears: number | null
  vesselTypes: string[]
  tradingAreas: string[]
  skills: string[]
  /** Part B5: the website's "Available from" date (YYYY-MM-DD) and "Open to shore career" (Maritime experience card). */
  availableFrom: string | null
  openToShoreCareer: boolean
  /** Experience, current roles first, then newest first (the website's order). */
  experience: MobileProfileExperience[]
  /** Licences & Credentials: Sea N Shore certificates first (newest first), then the member's own credentials. */
  certificates: MobileProfileCertificate[]
  isViewer: boolean
}

/** One Experience entry, as the public profile shows it. */
export type MobileProfileExperience = {
  type: ProfileExperienceTrack
  /** The website's badge: "Sea service", "Shore role", "Training / education" or "Work / other role". */
  typeLabel: string
  /** Rank / role, or the course or role title. */
  title: string
  /** Company / ship manager or institution, as the member typed it (not linked to an organization page). */
  company: string | null
  vessel: string | null
  location: string | null
  /** Sea service only (the website shows these four for sea service). */
  vesselType: string | null
  cargo: string[]
  engine: string[]
  tradingAreas: string[]
  /** YYYY-MM-DD (the website shows month and year). */
  startDate: string | null
  /** YYYY-MM-DD; null while `current` (the website says "Present"). */
  endDate: string | null
  current: boolean
  /** Plain text with line breaks. */
  description: string | null
}

/** One Licences & Credentials entry, as the public profile shows it. */
export type MobileProfileCertificate = {
  /** sea_n_shore: earned on Sea N Shore Learning; credential: added by the member (self-reported until reviewed). */
  source: 'sea_n_shore' | 'credential'
  name: string
  /** For a Sea N Shore certificate, its course's publisher (the website adds "· Sea N Shore Learning"). */
  issuer: string | null
  /** YYYY-MM-DD. */
  issuedAt: string | null
  /** YYYY-MM-DD; null with `noExpiry` ("No expiry") or when the member gave no date. */
  expiresAt: string | null
  noExpiry: boolean
  /** The website's "Expired" badge (Sea N Shore certificates). */
  expired: boolean
  /** A Sea N Shore certificate not self-issued, or a credential a review verified. */
  verified: boolean
  /**
   * The website's badge: "Verified by Sea N Shore" or "Self-issued" for Sea N Shore certificates; "Verified",
   * "Verification pending", "Needs review" or "Self-reported" for credentials.
   */
  status: string
}

function dateOnly(value: string | null) {
  return value ? value.slice(0, 10) : null
}

export function toMobileExperience(record: ProfileExperienceRecord): MobileProfileExperience {
  const seaService = record.track === 'sea_service'
  return {
    type: record.track,
    typeLabel: EXPERIENCE_TRACK_LABELS[record.track],
    title: record.title,
    company: record.organization,
    vessel: record.vessel,
    location: record.location,
    vesselType: seaService ? record.vesselType : null,
    cargo: seaService ? [...record.cargoExperience] : [],
    engine: seaService ? [...record.engineExperience] : [],
    tradingAreas: seaService ? [...record.tradingAreas] : [],
    startDate: record.startedOn,
    endDate: record.isCurrent ? null : record.endedOn,
    current: record.isCurrent,
    description: record.description,
  }
}

export function toMobileLearningCertificate(certificate: ProfileLearningCertificate): MobileProfileCertificate {
  return {
    source: 'sea_n_shore',
    name: certificate.courseTitle,
    issuer: certificate.issuer,
    issuedAt: dateOnly(certificate.issuedAt),
    expiresAt: dateOnly(certificate.expiresAt),
    noExpiry: !certificate.expiresAt,
    expired: certificate.expired,
    // Round H (H2): a certificate from the member's own course or organization is not shown as verified.
    verified: !certificate.selfIssued,
    status: certificate.selfIssued ? 'Self-issued' : 'Verified by Sea N Shore',
  }
}

export function toMobileCredential(credential: ProfileCredentialRecord): MobileProfileCertificate {
  return {
    source: 'credential',
    name: credential.name,
    issuer: credential.issuer || null,
    issuedAt: dateOnly(credential.issuedOn),
    expiresAt: credential.noExpiry ? null : dateOnly(credential.expiresOn),
    noExpiry: credential.noExpiry,
    expired: false,
    verified: credential.verificationState === 'verified',
    status: credentialVerificationLabel(credential.verificationState),
  }
}

/** The website's "People similar to" shows five. */
const SIMILAR_PEOPLE_LIMIT = 5

const NO_PORTFOLIO: ProfilePortfolio = { experiences: [], credentials: [], learningCertificates: [] }

/** The website's rule for its Maritime Experience card (features/profiles/components/maritime-profile-card.tsx). */
export function isSeafarerProfile(profile: Pick<PublicProfile, 'persona' | 'profileType'>) {
  return profile.persona === 'seafarer' || (!profile.persona && profile.profileType === 'seafarer')
}

export function toMobileProfile(profile: PublicProfile, viewerId: string, portfolio: ProfilePortfolio = NO_PORTFOLIO, foundingMember = false): MobileProfile {
  const isViewer = profile.id === viewerId
  // The owner's 24 Dec rule, as the website's profile page: the professional record (the Maritime Experience card)
  // only for Seafarer profiles; the member always gets their own. Otherwise every key stays, empty, for older builds.
  const record = isViewer || isSeafarerProfile(profile)
  return {
    id: profile.id,
    slug: profile.slug,
    fullName: profile.fullName,
    foundingMember,
    memberType: profileIdentityLabel(profile),
    headline: profile.headline,
    summary: profile.summary,
    rank: record ? profile.rank : null,
    location: profile.location,
    avatarUrl: profile.avatarUrl ?? null,
    coverUrl: profile.coverUrl ?? null,
    currentCompany: profile.currentCompany
      ? { name: profile.currentCompany, organizationSlug: profile.currentOrganization?.slug ?? null }
      : null,
    currentVessel: record ? profile.currentVessel : null,
    sailingExperienceYears: record ? profile.sailingExperienceYears : null,
    vesselTypes: record ? [...profile.vesselTypes] : [],
    tradingAreas: record ? [...profile.tradingAreas] : [],
    skills: [...profile.skills],
    availableFrom: record ? profile.availableFrom ?? null : null,
    openToShoreCareer: record && profile.shoreCareerPreference === true,
    experience: portfolio.experiences.map(toMobileExperience),
    certificates: [
      ...(portfolio.learningCertificates ?? []).filter((certificate) => !certificate.hidden).map(toMobileLearningCertificate),
      ...portfolio.credentials.map(toMobileCredential),
    ],
    isViewer,
  }
}

export function toMobileProfileRelationship(state: RelationshipState): MobileProfileRelationship {
  return { following: state.following, connection: { ...state.connection } }
}

export function toMobileProfileNetwork(summary: ProfileNetworkSummary, fullName: string): MobileProfileNetwork {
  return {
    connections: summary.counts.connections,
    followers: summary.counts.followers,
    following: summary.counts.following,
    isOwner: summary.isOwner,
    canViewLists: summary.canViewLists,
    visibility: summary.isOwner ? summary.visibility ?? DEFAULT_CONNECTIONS_VISIBILITY : null,
    note: profileNetworkPrivacyNote(summary, fullName),
  }
}

export function toMobileProfileOrganization(organization: ProfileOrganization, origin: string): MobileProfileOrganization {
  const publicLogo = organization.verified && organization.logoUrl?.startsWith(PUBLIC_COMPANY_LOGO_PREFIX)
  return {
    slug: organization.slug,
    name: organization.name,
    logoUrl: publicLogo && organization.logoUrl ? new URL(organization.logoUrl, origin).toString() : null,
    verified: organization.verified,
    roleLabel: accessRoleLabel(organization.role),
    relation: organization.relation,
  }
}

export function createMobileProfiles(dependencies: {
  profileQueriesFor: (user: AwsVerifiedUser) => Pick<ReturnType<typeof createAwsProfileQueries>, 'getAwsPublicProfileBySlug'>
  /**
   * The public profile's portfolio (production: getProfilePortfolioById, see production-profiles.ts). Without it the
   * profile has no Experience or Licences & Credentials entries.
   */
  portfolioFor?: (profileId: string) => Promise<ProfilePortfolio>
  /** The website's getRelationshipState, for the member behind the token (getRelationshipStateFor). */
  relationshipFor: (user: AwsVerifiedUser, targetId: string) => Promise<RelationshipState>
  /** The website's getProfileNetworkSummary(viewerId, profileId). */
  networkSummary: (viewerId: string, profileId: string) => Promise<ProfileNetworkSummary | null>
  /** Part B5: the website's getProfileOrganizations (listed organizations the member belongs to). */
  organizationsFor?: (profileId: string) => Promise<ProfileOrganization[]>
  /** Part B5: the website's "People similar to" for the member behind the token (getPeopleSimilarToFor). */
  similarPeopleFor?: (user: AwsVerifiedUser, profileId: string) => Promise<NetworkProfile[]>
  /** The public website origin (absolute logo links). */
  siteOrigin?: () => string
  /** Founding Member badge holders among these members (owner, 28 Dec 2026); without it, no badges. */
  foundingBadgesFor?: (profileIds: string[]) => Promise<Set<string>>
}) {
  return {
    async bySlug(user: AwsVerifiedUser, slug: string) {
      // Passed as the website's /people/[slug] page passes it; only absurd lengths are refused before the database.
      if (!slug || slug.length > 100) return mobileError(404, 'not_found', 'This profile isn’t available.')
      const profile = await dependencies.profileQueriesFor(user).getAwsPublicProfileBySlug(slug)
      if (!profile) return mobileError(404, 'not_found', 'This profile isn’t available.')
      // Read only for a profile this viewer may see, as the website page reads it after the profile.
      const viewingSomeoneElse = profile.id !== user.id
      // As the website's /people/[slug] page: no relationship on one's own profile; counts are null if they fail.
      const [portfolio, relationship, summary, organizations, similar] = await Promise.all([
        dependencies.portfolioFor ? dependencies.portfolioFor(profile.id) : NO_PORTFOLIO,
        viewingSomeoneElse ? dependencies.relationshipFor(user, profile.id) : null,
        dependencies.networkSummary(user.id, profile.id).catch(() => null),
        // Part B5, as the website's page: organizations for every profile, similar people on someone else's only.
        dependencies.organizationsFor ? dependencies.organizationsFor(profile.id).catch(() => []) : [],
        viewingSomeoneElse && dependencies.similarPeopleFor ? dependencies.similarPeopleFor(user, profile.id).catch(() => []) : [],
      ])
      const origin = dependencies.siteOrigin?.() ?? null
      const shownSimilar = similar.slice(0, SIMILAR_PEOPLE_LIMIT)
      const badges = dependencies.foundingBadgesFor
        ? await dependencies.foundingBadgesFor([profile.id, ...shownSimilar.map((person) => person.id)]).catch(() => new Set<string>())
        : new Set<string>()
      return mobileJson({
        profile: toMobileProfile(profile, user.id, portfolio, badges.has(profile.id)),
        relationship: relationship ? toMobileProfileRelationship(relationship) : null,
        network: summary ? toMobileProfileNetwork(summary, profile.fullName) : null,
        organizations: origin ? organizations.map((organization) => toMobileProfileOrganization(organization, origin)) : [],
        similarPeople: shownSimilar.map((person) => toMobileNetworkPerson(badges.has(person.id) ? { ...person, foundingMember: true } : person)) satisfies MobileNetworkPerson[],
      })
    },
  }
}
