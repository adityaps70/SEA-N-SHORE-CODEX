'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireAwsUser } from '@/features/auth/aws-queries'
import type { CrewActionResult } from './crew-actions'
import { checkCrewCsvRows, crewCsvRowErrorMessage, crewCsvSendResult, parseCrewCsv, CREW_CSV_MAX_CHARS, type CrewCsvCheckedRow } from './crew-csv'
import { crewRepository, type InviteLimits } from './crew-repository'
import { companyTrainingErrorMessage } from './member-answers'
import { seatRefusalMessage } from './seat-rules'
import { trainingRepository } from './training-repository'

/**
 * Company private training, part 3b: add staff from a CSV file, with a preview first. Only the organization's owners,
 * administrators and learning managers (checked again in the repository on every call). The preview writes nothing;
 * "Send invitations" reads and checks the same text again on the server and sends only the rows that are OK. Results
 * never go to logs; the audit event holds counts only.
 */

export type CrewCsvPreviewRow = { row: number; email: string; rank: string | null; vessel: string | null; error: string | null }

export type CrewCsvPreview = {
  rows: CrewCsvPreviewRow[]
  total: number
  ready: number
  withErrors: number
  limits: InviteLimits
}

export type CrewCsvPreviewResult = { ok: true; preview: CrewCsvPreview } | { ok: false; error: string }

const uuid = z.string().uuid()

async function checkedRows(actorId: string, companyId: string, text: string) {
  const parsed = parseCrewCsv(text)
  if (!parsed.ok) return parsed
  const emails = [...new Set(parsed.records.map((record) => record.email).filter(Boolean))]
  const known = await crewRepository.previewInvites({ actorId }, companyId, emails)
  const rows = checkCrewCsvRows(parsed.records, { staff: new Set(known.staff), invited: new Set(known.invited) })
  return { ok: true as const, rows, limits: known.limits }
}

function previewRow(row: CrewCsvCheckedRow): CrewCsvPreviewRow {
  return { row: row.row, email: row.email.slice(0, 254), rank: row.rank?.slice(0, 120) ?? null, vessel: row.vessel?.slice(0, 120) ?? null, error: crewCsvRowErrorMessage(row) }
}

function inputText(text: unknown) {
  const value = typeof text === 'string' ? text : ''
  return value.length > CREW_CSV_MAX_CHARS + 1 ? value.slice(0, CREW_CSV_MAX_CHARS + 1) : value
}

/** Checks every row and shows the result. Sends nothing. */
export async function previewCrewCsvAction(companyId: string, text: string): Promise<CrewCsvPreviewResult> {
  if (!uuid.safeParse(companyId).success) return { ok: false, error: seatRefusalMessage('company_not_found') }
  try {
    const user = await requireAwsUser()
    const checked = await checkedRows(user.id, companyId, inputText(text))
    if (!checked.ok) return checked
    const ready = checked.rows.filter((row) => !row.error).length
    return {
      ok: true,
      preview: { rows: checked.rows.map(previewRow), total: checked.rows.length, ready, withErrors: checked.rows.length - ready, limits: checked.limits },
    }
  } catch (error) {
    return { ok: false, error: companyTrainingErrorMessage(error, 'We could not read this list. Please try again.') }
  }
}

export async function sendCrewCsvAction(companyId: string, text: string): Promise<CrewActionResult> {
  if (!uuid.safeParse(companyId).success) return { ok: false, error: seatRefusalMessage('company_not_found') }
  try {
    const user = await requireAwsUser()
    const checked = await checkedRows(user.id, companyId, inputText(text))
    if (!checked.ok) return checked
    const ready = checked.rows.filter((row) => !row.error)
    if (!ready.length) return { ok: false, error: 'No rows are ready to invite. Fix the rows with a problem and check the list again.' }
    const outcome = await crewRepository.inviteFromCsv({ actorId: user.id }, companyId, {
      entries: ready.map((row) => ({ email: row.email, rank: row.rank, vessel: row.vessel })),
      rows: checked.rows.length,
    })
    const slug = await trainingRepository.companySlug(companyId).catch(() => null)
    if (slug) {
      try {
        revalidatePath(`/organizations/${slug}/training`)
      } catch {
        // Best effort.
      }
    }
    return crewCsvSendResult(outcome, checked.rows.length - ready.length)
  } catch (error) {
    return { ok: false, error: companyTrainingErrorMessage(error, 'We could not send these invitations. Please try again.') }
  }
}
