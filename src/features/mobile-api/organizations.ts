import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { JobListing } from '@/features/jobs/types'
import { companySizeLabel, organizationTagline } from '@/features/organizations/organization-page-profile'
import type { OrganizationWorkspace } from '@/features/organizations/workspace-repository'
import { mobileError, mobileJson } from './http'
import { toMobileJobSummary, type MobileJobSummary } from './jobs'

/**
 * Mobile app (API v1): an organisation's page, as the website's signed-in page shows it (/organizations/[slug]):
 * its header and About, and its open jobs (the website's Jobs tab, up to 30). Its posts are
 * GET /organizations/:slug/posts (features/mobile-api/feed.ts). A closed organisation is not found, as it is for anyone
 * outside it on the website. Logo and cover are signed media-CDN addresses (no cookies needed).
 *
 * GET /organizations/:slug → { organization, jobs }
 */
export type MobileOrganization = {
  id: string
  slug: string
  name: string
  logoUrl: string | null
  coverUrl: string | null
  verified: boolean
  /** Nobody manages the page yet (added by a member who works there). */
  unclaimed: boolean
  type: string | null
  tagline: string | null
  /** Plain text with line breaks. */
  about: string | null
  website: string | null
  size: string | null
  offices: string[]
  specialties: string[]
  vesselTypes: string[]
  fleet: string | null
  followers: number
}

const UNAVAILABLE = 'This organisation isn’t available.'
const JOBS_LIMIT = 30

export function createMobileOrganizations(deps: {
  getBySlug: (slug: string) => Promise<OrganizationWorkspace | null>
  countFollowers: (companyId: string) => Promise<number>
  listJobs: (companyId: string, limit: number) => Promise<JobListing[]>
  sign: (path: string) => Promise<string>
  siteOrigin: () => string
}) {
  const signed = (path: string | null) => path ? deps.sign(path).catch(() => null) : Promise.resolve(null)

  return {
    /** GET /api/mobile/v1/organizations/:slug */
    async organization(_user: AwsVerifiedUser, slug: string) {
      if (!slug || slug.length > 200) return mobileError(404, 'not_found', UNAVAILABLE)
      const workspace = await deps.getBySlug(slug)
      if (!workspace || workspace.closure) return mobileError(404, 'not_found', UNAVAILABLE)
      const [logoUrl, coverUrl, followers, jobs] = await Promise.all([
        signed(workspace.logoPath),
        signed(workspace.coverPath),
        deps.countFollowers(workspace.id).catch(() => 0),
        deps.listJobs(workspace.id, JOBS_LIMIT).catch((): JobListing[] => []),
      ])
      const organization: MobileOrganization = {
        id: workspace.id,
        slug: workspace.slug,
        name: workspace.name,
        logoUrl,
        coverUrl,
        verified: workspace.verified,
        unclaimed: Boolean(workspace.unclaimed),
        type: workspace.companyType,
        tagline: organizationTagline(workspace) || null,
        about: workspace.description?.trim() || null,
        website: workspace.website,
        size: companySizeLabel(workspace.companySize),
        offices: workspace.officeLocations,
        specialties: workspace.specialties,
        vesselTypes: workspace.vesselTypes,
        fleet: workspace.fleetSummary?.trim() || null,
        followers,
      }
      const origin = deps.siteOrigin()
      return mobileJson({ organization, jobs: jobs.map((job): MobileJobSummary => toMobileJobSummary(job, origin)) })
    },
  }
}
