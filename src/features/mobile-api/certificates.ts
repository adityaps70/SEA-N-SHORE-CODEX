import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { LearnerCertificateSummary, ProfileLearningCertificate } from '@/features/learning/certificate-repository'
import { mobileError, mobileJson, readMobileJsonBody } from './http'

/**
 * Mobile app (API v1, batch 8): the member's own learning certificates, as My Learning and the profile show them.
 *
 * GET  /learn/certificates                              { certificates: MobileCertificate[] }   newest first
 * GET  /learn/certificates/:enrollmentId/pdf            the PDF (issued on first download once the course is complete)
 * POST /learn/certificates/:certificateId/visibility    { hidden: boolean } → { certificateId, hidden }   on the public profile
 *
 * Every certificate the member holds is listed, whichever course it came from: it is their own record, with no price
 * or purchase. A self-issued certificate (the learner's own course or organization) is marked, as on the profile.
 */

export type MobileCertificate = {
  certificateId: string
  enrollmentId: string
  courseTitle: string
  issuer: string | null
  number: string | null
  issuedAt: string
  expiresAt: string | null
  expired: boolean
  /** Issued by the learner's own course or organization: a completion record, not one Sea N Shore verifies. */
  selfIssued: boolean
  hiddenFromProfile: boolean
  /** The public page anyone can use to check it. */
  verifyUrl: string
}

export type MobileCertificatesDependencies = {
  listForLearner: (learnerId: string) => Promise<LearnerCertificateSummary[]>
  listForProfile: (profileId: string) => Promise<ProfileLearningCertificate[]>
  pdf: (learnerId: string, enrollmentId: string) => Promise<{ bytes: Uint8Array; fileName: string } | null>
  setHidden: (learnerId: string, certificateId: string, hidden: boolean) => Promise<unknown>
  siteOrigin: () => string
}

const uuid = z.string().uuid()
const visibilityBody = z.object({ hidden: z.boolean() }).strict()
const NOT_AVAILABLE = 'This certificate isn’t available yet. Finish the course to get it.'

export function createMobileCertificates(deps: MobileCertificatesDependencies) {
  return {
    async list(user: AwsVerifiedUser) {
      const [mine, onProfile] = await Promise.all([deps.listForLearner(user.id), deps.listForProfile(user.id)])
      const profile = new Map(onProfile.map((certificate) => [certificate.certificateId, certificate]))
      const certificates: MobileCertificate[] = mine.map((certificate) => {
        const shown = profile.get(certificate.certificateId)
        return {
          certificateId: certificate.certificateId,
          enrollmentId: certificate.enrollmentId,
          courseTitle: certificate.courseTitle,
          issuer: shown?.issuer ?? null,
          number: shown?.number ?? null,
          issuedAt: certificate.issuedAt,
          expiresAt: certificate.expiresAt,
          expired: certificate.expired,
          selfIssued: shown?.selfIssued ?? false,
          hiddenFromProfile: shown?.hidden ?? false,
          verifyUrl: new URL(`/certificates/${certificate.verificationCode}`, deps.siteOrigin()).toString(),
        }
      })
      return mobileJson({ certificates })
    },

    async pdf(user: AwsVerifiedUser, enrollmentId: string) {
      if (!uuid.safeParse(enrollmentId).success) return mobileError(404, 'not_found', NOT_AVAILABLE)
      try {
        const pdf = await deps.pdf(user.id, enrollmentId)
        if (!pdf) return mobileError(404, 'not_found', NOT_AVAILABLE)
        return new Response(Buffer.from(pdf.bytes), {
          status: 200,
          headers: {
            'Content-Type': 'application/pdf',
            'Content-Disposition': `attachment; filename="${pdf.fileName}"`,
            'Cache-Control': 'private, no-store',
            'X-Content-Type-Options': 'nosniff',
          },
        })
      } catch (error) {
        if (error instanceof Error && error.message === 'certificate_enrollment_not_accessible') return mobileError(404, 'not_found', NOT_AVAILABLE)
        throw error
      }
    },

    async visibility(user: AwsVerifiedUser, certificateId: string, request: Request) {
      if (!uuid.safeParse(certificateId).success) return mobileError(404, 'not_found', 'Invalid certificate.')
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const parsed = visibilityBody.safeParse(body.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Choose show or hide.')
      try {
        await deps.setHidden(user.id, certificateId, parsed.data.hidden)
      } catch (error) {
        if (error instanceof Error && error.message === 'certificate_not_found') return mobileError(404, 'not_found', 'Invalid certificate.')
        return mobileError(500, 'server_error', 'We could not update this certificate. Please try again.')
      }
      return mobileJson({ certificateId, hidden: parsed.data.hidden })
    },
  }
}
