'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { z } from 'zod'
import { createDocumentUpload, removeDocumentFiles, verifyUploadedDocument, type UploadedDocument } from './documents'
import { failureFrom, refuse, type OpportunityFailure } from './errors'
import { interestRepository } from './interest-repository'
import { listingRepository } from './listing-repository'
import { managedListingHref, organizationOpportunitiesHref } from './paths'
import { parseListing, readListingForm } from './schemas'
import { requireOpportunitiesAction } from './server'

/**
 * The organization's side: write a listing, add documents, send it for review, pause or close it, and answer
 * interested members. Every action refuses while the section is off for this member; who may do what is checked in the
 * repository, inside the same transaction as the change.
 */
export type ListingActionResult = { ok: true; message: string } | OpportunityFailure
export type ListingFormState = ({ status: 'idle' } | { status: 'done'; result: ListingActionResult })

const id = z.uuid()
const organizationSlug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
const documentSchema = z.object({ fileName: z.string().min(1).max(255), mimeType: z.string().max(100), sizeBytes: z.number().int(), kind: z.enum(['document', 'certificate']).default('document') })

/** Runs one change and answers plainly. A signed-out member, a switched-off section or a fault never throws. */
async function change(name: string, work: (actorId: string) => Promise<string>): Promise<ListingActionResult> {
  try {
    const user = await requireOpportunitiesAction()
    const message = await work(user.id)
    revalidatePath('/organizations/[slug]/opportunities', 'layout')
    return { ok: true, message }
  } catch (error) {
    return failureFrom(error, name)
  }
}

export async function createListingAction(organization: { companyId: string; slug: string }, _previous: ListingFormState, formData: FormData): Promise<ListingFormState> {
  let created: string
  try {
    const user = await requireOpportunitiesAction()
    const target = z.object({ companyId: id, slug: organizationSlug }).safeParse(organization)
    if (!target.success) refuse('not_allowed')
    const listing = parseListing(readListingForm(formData))
    if (!listing.ok) refuse('incomplete', listing.fieldErrors)
    const opportunityId = await listingRepository.createDraft(user.id, target.data.companyId, listing.content)
    revalidatePath('/organizations/[slug]/opportunities', 'layout')
    created = managedListingHref(target.data.slug, opportunityId)
  } catch (error) {
    return { status: 'done', result: failureFrom(error, 'create_listing') }
  }
  redirect(created)
}

/** "Save draft", or (intent "submit") save and send for review. */
export async function saveListingAction(opportunityId: string, _previous: ListingFormState, formData: FormData): Promise<ListingFormState> {
  const result = await change('save_listing', async (actorId) => {
    if (!id.safeParse(opportunityId).success) refuse('not_found')
    const listing = parseListing(readListingForm(formData))
    if (!listing.ok) refuse('incomplete', listing.fieldErrors)
    await listingRepository.saveDraft(actorId, opportunityId, listing.content)
    if (formData.get('intent') !== 'submit') return 'Draft saved.'
    await listingRepository.submit(actorId, opportunityId)
    return 'Sent to Sea N Shore for review.'
  })
  return { status: 'done', result }
}

const LISTING_CHANGES = {
  edit: { run: (actorId: string, listing: string) => listingRepository.startEdit(actorId, listing), message: 'You can change the listing now.' },
  take_back: { run: (actorId: string, listing: string) => listingRepository.takeBack(actorId, listing), message: 'Taken back from review. You can change it now.' },
  pause: { run: (actorId: string, listing: string) => listingRepository.setState(actorId, listing, 'paused'), message: 'Paused. Members can’t see this listing.' },
  resume: { run: (actorId: string, listing: string) => listingRepository.setState(actorId, listing, 'open'), message: 'Members can see this listing again.' },
  close: { run: (actorId: string, listing: string) => listingRepository.setState(actorId, listing, 'closed'), message: 'This listing is closed.' },
} as const
export type ListingChange = keyof typeof LISTING_CHANGES

export async function changeListingAction(opportunityId: string, kind: ListingChange): Promise<ListingActionResult> {
  return change(`listing_${String(kind).slice(0, 20)}`, async (actorId) => {
    if (!id.safeParse(opportunityId).success || !Object.hasOwn(LISTING_CHANGES, kind)) refuse('not_found')
    await LISTING_CHANGES[kind].run(actorId, opportunityId)
    return LISTING_CHANGES[kind].message
  })
}

/** Deletes a draft, or the unfinished edit of an approved listing. */
export async function discardListingDraftAction(opportunityId: string, slug: string): Promise<ListingActionResult> {
  const result = await change('discard_listing_draft', async (actorId) => {
    if (!id.safeParse(opportunityId).success) refuse('not_found')
    await removeDocumentFiles(await listingRepository.discardDraft(actorId, opportunityId))
    return 'Deleted.'
  })
  if (result.ok && organizationSlug.safeParse(slug).success) redirect(organizationOpportunitiesHref(slug))
  return result
}

export async function prepareListingDocumentAction(opportunityId: string, input: unknown): Promise<({ ok: true } & UploadedDocument & { uploadUrl: string }) | OpportunityFailure> {
  try {
    const user = await requireOpportunitiesAction()
    const metadata = documentSchema.safeParse(input)
    if (!id.safeParse(opportunityId).success || !metadata.success) refuse('document_invalid')
    const { companyId } = await listingRepository.assertCanAddDocument(user.id, opportunityId, metadata.data.kind)
    return { ok: true, ...await createDocumentUpload({ companyId, opportunityId }, metadata.data) }
  } catch (error) {
    return failureFrom(error, 'prepare_document')
  }
}

/** After the browser uploaded the file: check the stored file, then attach it (not shown to members yet). */
export async function addListingDocumentAction(opportunityId: string, input: unknown): Promise<ListingActionResult> {
  return change('add_document', async (actorId) => {
    const document = documentSchema.extend({ storagePath: z.string().max(300) }).safeParse(input)
    if (!id.safeParse(opportunityId).success || !document.success) refuse('document_invalid')
    const { companyId } = await listingRepository.assertCanAddDocument(actorId, opportunityId, document.data.kind)
    const verified = await verifyUploadedDocument({ companyId, opportunityId }, document.data)
    await listingRepository.addDocument(actorId, opportunityId, verified, document.data.kind)
    if (document.data.kind === 'certificate') return 'Certificate added. Only Sea N Shore’s reviewers can open it.'
    return 'Document added. Only you and Sea N Shore’s reviewers can open it.'
  })
}

export async function showListingDocumentAction(opportunityId: string, documentId: string, showToMembers: boolean): Promise<ListingActionResult> {
  return change('show_document', async (actorId) => {
    if (!id.safeParse(opportunityId).success || !id.safeParse(documentId).success) refuse('not_found')
    await listingRepository.setDocumentVisibility(actorId, opportunityId, documentId, showToMembers === true)
    return showToMembers === true ? 'Members will see this document once the listing is approved.' : 'Members won’t see this document.'
  })
}

export async function removeListingDocumentAction(opportunityId: string, documentId: string): Promise<ListingActionResult> {
  return change('remove_document', async (actorId) => {
    if (!id.safeParse(opportunityId).success || !id.safeParse(documentId).success) refuse('not_found')
    await removeDocumentFiles(await listingRepository.removeDocument(actorId, opportunityId, documentId))
    return 'Document removed.'
  })
}

/** The contact person, an owner or an administrator answers a member's request. */
export async function answerInterestAction(interestId: string, decision: 'accepted' | 'declined'): Promise<({ ok: true; conversationId: string | null }) | OpportunityFailure> {
  try {
    const user = await requireOpportunitiesAction()
    if (!id.safeParse(interestId).success || (decision !== 'accepted' && decision !== 'declined')) refuse('not_found')
    const { conversationId } = await interestRepository.decide(user.id, interestId, decision)
    revalidatePath('/organizations/[slug]/opportunities', 'layout')
    return { ok: true, conversationId }
  } catch (error) {
    return failureFrom(error, 'answer_interest')
  }
}
