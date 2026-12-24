import type { ProfileLearningCertificate } from '@/features/learning/certificate-repository'
export const profileExperienceTracks = [
  'sea_service',
  'shore_role',
  'training',
  'other_maritime',
] as const

export type ProfileExperienceTrack = (typeof profileExperienceTracks)[number]

export const credentialVerificationStates = [
  'self_reported',
  'pending',
  'verified',
  'rejected',
] as const

export type CredentialVerificationState = (typeof credentialVerificationStates)[number]

/** The badge a credential shows on a profile (website and app). */
export function credentialVerificationLabel(state: CredentialVerificationState) {
  switch (state) {
    case 'verified':
      return 'Verified'
    case 'pending':
      return 'Verification pending'
    case 'rejected':
      return 'Needs review'
    default:
      return 'Self-reported'
  }
}

export type ProfileExperienceRecord = {
  id: string
  profileId: string
  track: ProfileExperienceTrack
  title: string
  organization: string | null
  vessel: string | null
  vesselType: string | null
  location: string | null
  startedOn: string | null
  endedOn: string | null
  isCurrent: boolean
  description: string | null
  cargoExperience: string[]
  engineExperience: string[]
  tradingAreas: string[]
  sortOrder: number
}

export type ProfileCredentialRecord = {
  id: string
  profileId: string
  name: string
  issuer: string
  credentialNumber: string | null
  issuedOn: string | null
  expiresOn: string | null
  noExpiry: boolean
  verificationState: CredentialVerificationState
  sortOrder: number
}

export type ProfilePortfolio = {
  experiences: ProfileExperienceRecord[]
  credentials: ProfileCredentialRecord[]
  /** Learning round B (B5): Sea N Shore certificates, when the caller asked for them. */
  learningCertificates?: ProfileLearningCertificate[]
}
