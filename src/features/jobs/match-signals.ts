import { ladderDistance } from '@/features/roles/taxonomy'
import {
  certificateTypeByCode,
  certificateTypeForText,
  normaliseTaxonomyText,
  vesselTypeByCode,
  vesselTypeCodes,
} from '@/features/taxonomy/maritime-taxonomy'
import type { JobCandidateProfile, JobCredential, JobListing } from './types'

/**
 * Bug fix (Dec): how a job's vessel types and certificates are compared with a member's profile, shared by
 * the round-12 match (matching.ts) and matching v2 (ranking/job-scorer.ts). Before, round 12 compared the
 * profile's vessel-type text and certificate names with a plain lower-case match while v2 used taxonomy
 * codes and the sea-service history, so the same application read "Bulk Carrier experience matches" on one
 * screen and "Vessel type: none on your profile" on another.
 */

/** The certificate type code of a requirement or credential: stored, else read from the name. */
export function certificateCode(item: { name: string; code?: string | null }): string | null {
  return item.code ?? certificateTypeForText(item.name)
}

/**
 * Whether a credential satisfies a required certificate. COC grades: a higher grade on the same
 * ladder satisfies a lower one (Master covers Chief Mate); an ungraded COC covers a graded
 * requirement only when the member's own rank is at or above that grade.
 */
export function credentialSatisfies(credential: JobCredential, requiredName: string, requiredCode: string | null, memberRoleKeys: readonly string[]): boolean {
  const credentialCode = certificateCode(credential)
  if (requiredCode && credentialCode) {
    if (credentialCode === requiredCode) return true
    const required = certificateTypeByCode(requiredCode)
    const held = certificateTypeByCode(credentialCode)
    if (required?.category === 'coc' && held?.category === 'coc') {
      if (!required.cocRankCode) return true
      if (held.cocRankCode) {
        const distance = ladderDistance(held.cocRankCode, required.cocRankCode)
        return distance !== null && distance <= 0
      }
      return memberRoleKeys.some((key) => {
        const distance = ladderDistance(key, required.cocRankCode)
        return distance !== null && distance <= 0
      })
    }
    return false
  }
  return normaliseTaxonomyText(credential.name) === normaliseTaxonomyText(requiredName)
}

/** The code a job gives a required certificate: its stored code when the job lists one, else read from the name. */
export function requirementCode(job: Pick<JobListing, 'certificateList'>, requiredName: string): string | null {
  const listed = job.certificateList?.find((item) => item.name === requiredName)
  return listed?.code ?? certificateTypeForText(requiredName)
}

/** The vessel-type codes a job asks for: stored, plus those read from its vessel-type text. */
export function jobVesselCodes(job: Pick<JobListing, 'vesselTypes' | 'vesselTypeCodes'>): string[] {
  return [...new Set([...(job.vesselTypeCodes ?? []), ...vesselTypeCodes(job.vesselTypes)])]
}

/** A member's vessel-type codes: the profile's vessel types (stored and read from the text) and the sea-service history. */
export function memberVesselCodes(profile: Pick<JobCandidateProfile, 'vesselTypes' | 'vesselTypeCodes' | 'experiences'>): string[] {
  const historyCodes = (profile.experiences ?? []).flatMap((experience) => (experience.vesselTypeCode ? [experience.vesselTypeCode] : []))
  return [...new Set([...(profile.vesselTypeCodes ?? []), ...vesselTypeCodes(profile.vesselTypes), ...historyCodes])]
}

/** The vessel types a member has, by name, for "yours" in the match checks. */
export function memberVesselNames(profile: Pick<JobCandidateProfile, 'vesselTypes' | 'vesselTypeCodes' | 'experiences'>): string[] {
  return [...new Set([...profile.vesselTypes, ...memberVesselCodes(profile).map((code) => vesselTypeByCode(code)?.name ?? code)])]
}

/**
 * The job's vessel type the member has sailed on (same code, else the same text), as a code or the job's
 * text; null when none.
 */
export function exactVesselMatch(
  job: Pick<JobListing, 'vesselTypes' | 'vesselTypeCodes'>,
  profile: Pick<JobCandidateProfile, 'vesselTypes' | 'vesselTypeCodes' | 'experiences'>,
): string | null {
  const memberCodes = memberVesselCodes(profile)
  return jobVesselCodes(job).find((code) => memberCodes.includes(code))
    ?? job.vesselTypes.find((vessel) => profile.vesselTypes.some((own) => normaliseTaxonomyText(own) === normaliseTaxonomyText(vessel)))
    ?? null
}

/** "Bulk Carrier" for a vessel-type code, else the text as given. */
export function vesselLabel(codeOrText: string): string {
  return vesselTypeByCode(codeOrText)?.name ?? codeOrText
}
