import { createMediaDownloadUrl, createMediaUploadUrl, deleteMediaObject, headMediaObject } from '@/lib/aws/storage'
import { verifyStoredUploadSignature } from '@/lib/uploads/verify-stored-upload'
import {
  buildOpportunityDocumentPath,
  isOwnedOpportunityDocumentPath,
  OPPORTUNITY_DOCUMENT_MIME,
  opportunityDocumentDisposition,
  validateOpportunityDocument,
  type OpportunityDocumentMetadata,
} from './document-policy'
import { refuse } from './errors'

/** Listing documents in private storage, like job application CVs: signed upload, then a check of the stored file. */

/** Long enough to open the file once; the link is made again on every request, after the access check. */
export const DOCUMENT_LINK_SECONDS = 60

type Listing = { companyId: string; opportunityId: string }
export type UploadedDocument = OpportunityDocumentMetadata & { storagePath: string }

export async function createDocumentUpload(listing: Listing, metadata: OpportunityDocumentMetadata): Promise<UploadedDocument & { uploadUrl: string }> {
  const valid = validateOpportunityDocument(metadata)
  if (!valid) refuse('document_invalid')
  const storagePath = buildOpportunityDocumentPath(listing)
  return { ...valid, storagePath, uploadUrl: await createMediaUploadUrl({ key: storagePath, contentType: valid.mimeType }) }
}

/** The stored file is on this listing's path, has the size and type it was announced with, and really is a PDF. */
export async function verifyUploadedDocument(listing: Listing, document: UploadedDocument): Promise<UploadedDocument> {
  const valid = validateOpportunityDocument(document)
  if (!valid || !isOwnedOpportunityDocumentPath({ ...listing, storagePath: document.storagePath })) refuse('document_invalid')
  const stored = await headMediaObject(document.storagePath).catch(() => refuse('document_unavailable'))
  if (stored.contentType?.split(';', 1)[0]?.trim().toLowerCase() !== valid.mimeType || stored.contentLength !== valid.sizeBytes) {
    await deleteMediaObject(document.storagePath).catch(() => undefined)
    refuse('document_invalid')
  }
  const content = await verifyStoredUploadSignature(document.storagePath, valid.mimeType, valid.sizeBytes)
  if (content === 'unavailable') refuse('document_unavailable')
  if (content === 'mismatch') {
    await deleteMediaObject(document.storagePath).catch(() => undefined)
    refuse('document_not_pdf')
  }
  return { ...valid, storagePath: document.storagePath }
}

/** Removes files no listing uses any more. A failure leaves a private file behind and is logged by count only. */
export async function removeDocumentFiles(paths: readonly string[]) {
  const results = await Promise.allSettled(paths.map((path) => deleteMediaObject(path)))
  const failed = results.filter((result) => result.status === 'rejected').length
  if (failed) console.error('[opportunity_document_cleanup_failed]', { failed })
}

export function createDocumentLink(document: { storagePath: string; fileName: string }) {
  return createMediaDownloadUrl({
    key: document.storagePath,
    contentType: OPPORTUNITY_DOCUMENT_MIME,
    contentDisposition: opportunityDocumentDisposition(document.fileName),
    expiresInSeconds: DOCUMENT_LINK_SECONDS,
  })
}
