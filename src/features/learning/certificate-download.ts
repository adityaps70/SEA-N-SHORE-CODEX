import { buildLearningCertificatePdf, type CertificateImage } from './certificate-pdf'
import { certificateRepository } from './certificate-repository'
import { certificateDisplayNumber } from './certificate-settings'
import { getMediaObject } from '@/lib/aws/storage'
import { siteUrlFor } from '@/lib/site-url'

/** The logo or signature copied onto the certificate; a missing picture never stops the download. */
async function readImage(path: string | null | undefined): Promise<CertificateImage | null> {
  if (!path) return null
  try {
    const object = await getMediaObject({ key: path, maxBytes: 2 * 1024 * 1024 })
    return { bytes: object.body, contentType: object.contentType }
  } catch {
    return null
  }
}

/**
 * A learner's own certificate for one enrolment, as a PDF: issued on first download once the course is complete (or
 * the final quiz passed). Null when there is none to issue yet. Throws 'certificate_enrollment_not_accessible' when the
 * enrolment is not the learner's. Shared by the website's download route and the app's (batch 8).
 */
export async function learnerCertificatePdf(learnerId: string, enrollmentId: string): Promise<{ bytes: Uint8Array; fileName: string } | null> {
  const certificate = await certificateRepository.ensureCertificateForEnrollment(learnerId, enrollmentId)
  if (!certificate) return null
  const verificationUrl = siteUrlFor(`/certificates/${certificate.verificationCode}`).toString()
  const [logo, signature] = await Promise.all([readImage(certificate.logoPath), readImage(certificate.signaturePath)])
  const bytes = await buildLearningCertificatePdf({ certificate, verificationUrl, images: { logo, signature } })
  return { bytes, fileName: `${certificateDisplayNumber(certificate)}.pdf` }
}
