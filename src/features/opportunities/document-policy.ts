import { LIMITS } from './options'

/** Listing documents: private PDFs under a path that names the organization and the listing. Safe to import anywhere. */
export const OPPORTUNITY_DOCUMENT_MIME = 'application/pdf' as const
export const OPPORTUNITY_DOCUMENT_PREFIX = 'opportunity-documents/'
const PDF_FILE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.pdf$/

export type OpportunityDocumentMetadata = { fileName: string; mimeType: string; sizeBytes: number }

export function validateOpportunityDocument(input: OpportunityDocumentMetadata): OpportunityDocumentMetadata | null {
  const fileName = input.fileName.trim()
  if (!fileName || fileName.length > 255 || !fileName.toLowerCase().endsWith('.pdf')) return null
  if (input.mimeType.trim().toLowerCase() !== OPPORTUNITY_DOCUMENT_MIME) return null
  if (!Number.isInteger(input.sizeBytes) || input.sizeBytes < 1 || input.sizeBytes > LIMITS.documentBytes) return null
  return { fileName, mimeType: OPPORTUNITY_DOCUMENT_MIME, sizeBytes: input.sizeBytes }
}

export function buildOpportunityDocumentPath(input: { companyId: string; opportunityId: string }) {
  return `${OPPORTUNITY_DOCUMENT_PREFIX}${input.companyId}/${input.opportunityId}/${crypto.randomUUID()}.pdf`
}

/** The path was issued for this organization and this listing, and holds nothing but a file name after it. */
export function isOwnedOpportunityDocumentPath(input: { companyId: string; opportunityId: string; storagePath: string }) {
  const prefix = `${OPPORTUNITY_DOCUMENT_PREFIX}${input.companyId}/${input.opportunityId}/`
  return input.storagePath.startsWith(prefix) && PDF_FILE.test(input.storagePath.slice(prefix.length))
}

/** A safe download name: plain ASCII fallback plus an RFC 5987 UTF-8 name. */
export function opportunityDocumentDisposition(fileName: string) {
  const cleaned = fileName.replace(/[\r\n"\\/]+/g, ' ').trim() || 'document.pdf'
  const ascii = cleaned.replace(/[^\x20-\x7e]+/g, '_')
  return `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(cleaned)}`
}
