import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import {
  DG_PROFILE_EXPLANATION,
  DG_PROFILE_FILE_ERROR,
  DG_PROFILE_VISIBILITY,
  MAX_PROFILE_DOCUMENT_BYTES,
  PROFILE_DOCUMENT_URL_TTL_SECONDS,
  type ProfileDocumentSummary,
} from '@/features/profiles/profile-document-policy'
import { DG_PROFILE_MESSAGES, type DgProfileDownload, type DgProfileUploadTicket, type DocumentResult } from '@/features/profiles/profile-document-service'
import { mobileError, mobileJson, readMobileJsonBody } from './http'

/**
 * Mobile app (API v1): the member's private DG Shipping profile PDF (batch 6), with the website's own document code
 * (features/profiles/profile-document-service.ts): the same rules (a PDF of up to 10 MB, seafarer profiles only), the
 * same signed upload straight to storage, the same check of the stored file before it is saved (the right size and
 * type, and bytes that really start like a PDF; anything else is deleted), and the same private one-minute download
 * link. Only the member's own document: the app never sees another member's.
 *
 * GET    /profile/dg-profile            → 200 { document: { fileName, sizeBytes, uploadedAt } | null, canUpload,
 *                                          explanation, visibility, maxBytes }  `canUpload`: the website's rule
 *                                          (seafarer profiles, and members still onboarding)
 * POST   /profile/dg-profile/upload { fileName, mimeType, sizeBytes }   fileName ends in .pdf; mimeType application/pdf
 *        → 200 { uploadUrl, storagePath, fileName, sizeBytes }; the app PUTs the file to `uploadUrl` with
 *          Content-Type application/pdf, then confirms:
 * POST   /profile/dg-profile { storagePath, fileName, sizeBytes }   → 200 { document }  (replaces an earlier one)
 * DELETE /profile/dg-profile            → 200 { removed }  (false when there was none)
 * GET    /profile/dg-profile/download   → 200 { url, expiresInSeconds }  a signed link that works for a minute;
 *                                          404 not_found when there is no document
 *
 * Errors: 400 invalid_request (the website's words: not a PDF, too big, the upload is missing or does not match),
 * 403 not_permitted (only seafarer profiles hold a DG profile; or the account is not active), 503
 * temporarily_unavailable (storage could not be reached). Never 401 for these: the app signs out on 401.
 */
export type MobileDgProfileDependencies = {
  /** The website's rule for who may hold one (canHoldDgProfile): false for an account it can't find. */
  canHold: (profileId: string) => Promise<boolean>
  getOwn: (profileId: string) => Promise<ProfileDocumentSummary | null>
  prepareUpload: (profileId: string, metadata: { fileName: string; mimeType: string; sizeBytes: number }) => Promise<DocumentResult<DgProfileUploadTicket>>
  confirmUpload: (profileId: string, reference: { storagePath: string; fileName: string; sizeBytes: number }) => Promise<DocumentResult<{ document: ProfileDocumentSummary }>>
  remove: (profileId: string) => Promise<boolean>
  download: (viewerId: string, ownerId: string) => Promise<DgProfileDownload>
}

/** The website's server actions take these shapes (features/profiles/profile-document-actions.ts). */
const metadataSchema = z.object({
  fileName: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(100),
  sizeBytes: z.number().int(),
}).strict()

const referenceSchema = z.object({
  storagePath: z.string().min(1).max(1024),
  fileName: z.string().min(1).max(255),
  sizeBytes: z.number().int(),
}).strict()

const NOT_PERMITTED = new Set<string>([DG_PROFILE_MESSAGES.notEligible, DG_PROFILE_MESSAGES.accountUnavailable])
const UNAVAILABLE = new Set<string>([DG_PROFILE_MESSAGES.prepareFailed, DG_PROFILE_MESSAGES.saveFailed])

function failure(error: string) {
  if (NOT_PERMITTED.has(error)) return mobileError(403, 'not_permitted', error)
  if (UNAVAILABLE.has(error)) return mobileError(503, 'temporarily_unavailable', error)
  return mobileError(400, 'invalid_request', error)
}

function documentJson(document: ProfileDocumentSummary) {
  return { fileName: document.fileName, sizeBytes: document.sizeBytes, uploadedAt: document.uploadedAt }
}

export function createMobileDgProfile(deps: MobileDgProfileDependencies) {
  return {
    /** GET /api/mobile/v1/profile/dg-profile */
    async get(user: AwsVerifiedUser) {
      const [document, canUpload] = await Promise.all([deps.getOwn(user.id), deps.canHold(user.id)])
      return mobileJson({
        document: document ? documentJson(document) : null,
        canUpload,
        explanation: DG_PROFILE_EXPLANATION,
        visibility: DG_PROFILE_VISIBILITY,
        maxBytes: MAX_PROFILE_DOCUMENT_BYTES,
      })
    },

    /** POST /api/mobile/v1/profile/dg-profile/upload */
    async prepareUpload(user: AwsVerifiedUser, request: Request) {
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const parsed = metadataSchema.safeParse(body.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', DG_PROFILE_FILE_ERROR)
      let result: DocumentResult<DgProfileUploadTicket>
      try {
        result = await deps.prepareUpload(user.id, parsed.data)
      } catch {
        return mobileError(503, 'temporarily_unavailable', DG_PROFILE_MESSAGES.prepareFailed)
      }
      if (!result.ok) return failure(result.error)
      return mobileJson({ uploadUrl: result.uploadUrl, storagePath: result.storagePath, fileName: result.fileName, sizeBytes: result.sizeBytes })
    },

    /** POST /api/mobile/v1/profile/dg-profile */
    async confirmUpload(user: AwsVerifiedUser, request: Request) {
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const parsed = referenceSchema.safeParse(body.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', DG_PROFILE_MESSAGES.mismatch)
      let result: DocumentResult<{ document: ProfileDocumentSummary }>
      try {
        result = await deps.confirmUpload(user.id, parsed.data)
      } catch {
        return mobileError(503, 'temporarily_unavailable', DG_PROFILE_MESSAGES.saveFailed)
      }
      if (!result.ok) return failure(result.error)
      return mobileJson({ document: documentJson(result.document) })
    },

    /** DELETE /api/mobile/v1/profile/dg-profile */
    async remove(user: AwsVerifiedUser) {
      try {
        return mobileJson({ removed: await deps.remove(user.id) })
      } catch {
        return mobileError(503, 'temporarily_unavailable', DG_PROFILE_MESSAGES.removeFailed)
      }
    },

    /** GET /api/mobile/v1/profile/dg-profile/download: the member's own document only. */
    async download(user: AwsVerifiedUser) {
      let download: DgProfileDownload
      try {
        download = await deps.download(user.id, user.id)
      } catch {
        return mobileError(503, 'temporarily_unavailable', 'We could not open this document right now. Please try again in a moment.')
      }
      if (download.status !== 'ok') return mobileError(404, 'not_found', 'This document is not available.')
      return mobileJson({ url: download.url, expiresInSeconds: PROFILE_DOCUMENT_URL_TTL_SECONDS })
    },
  }
}
