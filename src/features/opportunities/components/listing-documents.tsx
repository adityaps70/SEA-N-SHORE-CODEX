'use client'

import { useState, useTransition } from 'react'
import { FileText, Upload } from 'lucide-react'
import { secondaryButtonClass } from '@/components/ui/interactive-styles'
import { addListingDocumentAction, prepareListingDocumentAction, removeListingDocumentAction, showListingDocumentAction, type ListingActionResult } from '../listing-actions'
import { LIMITS } from '../options'
import { opportunityDocumentHref } from '../paths'
import type { DocumentKind, ListingCertificate, ListingDocument } from '../types'
import { ERROR_COPY } from '../wording'
import { fileSize } from './styles'

/** Runs one change at a time and says how it went. An upload goes straight to private storage, then is checked. */
function useDocumentChanges(opportunityId: string, kind: DocumentKind) {
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const [pending, startTransition] = useTransition()

  function run(work: () => Promise<ListingActionResult>) {
    setMessage(null)
    startTransition(async () => {
      const result = await work()
      setMessage({ ok: result.ok, text: result.ok ? result.message : result.error })
    })
  }

  async function upload(file: File): Promise<ListingActionResult> {
    const failed = (code: 'document_invalid' | 'document_unavailable'): ListingActionResult => ({ ok: false, code, error: ERROR_COPY[code] })
    if (file.type !== 'application/pdf' || !file.name.toLowerCase().endsWith('.pdf') || file.size < 1 || file.size > LIMITS.documentBytes) return failed('document_invalid')
    const prepared = await prepareListingDocumentAction(opportunityId, { kind, fileName: file.name, mimeType: file.type, sizeBytes: file.size })
    if (!prepared.ok) return prepared
    try {
      const response = await fetch(prepared.uploadUrl, { method: 'PUT', body: file, headers: { 'Content-Type': 'application/pdf' } })
      if (!response.ok) return failed('document_unavailable')
    } catch {
      return failed('document_unavailable')
    }
    return addListingDocumentAction(opportunityId, { kind, storagePath: prepared.storagePath, fileName: prepared.fileName, mimeType: prepared.mimeType, sizeBytes: prepared.sizeBytes })
  }

  return { message, pending, run, add: (file: File) => run(() => upload(file)) }
}

function AddPdf({ label, pending, onFile }: { label: string; pending: boolean; onFile: (file: File) => void }) {
  return (
    <label className={`flex items-center gap-3 rounded-2xl border border-dashed border-mist-200 bg-mist-50 p-4 transition focus-within:border-ocean-500 focus-within:ring-2 focus-within:ring-ocean-200 hover:border-ocean-300 hover:bg-white ${pending ? 'cursor-wait' : 'cursor-pointer'}`}>
      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-white text-ocean-700 shadow-sm"><Upload aria-hidden="true" className="size-4.5" /></span>
      <span className="min-w-0">
        <span className="block text-sm font-bold text-navy-950">{pending ? 'Please wait…' : label}</span>
        <span className="block text-xs text-muted">PDF only, up to 10 MB</span>
      </span>
      <input
        type="file"
        accept="application/pdf,.pdf"
        disabled={pending}
        className="sr-only"
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) onFile(file)
        }}
      />
    </label>
  )
}

const Outcome = ({ message }: { message: { ok: boolean; text: string } | null }) => message
  ? <p role={message.ok ? 'status' : 'alert'} className={`text-sm font-semibold ${message.ok ? 'text-emerald-800' : 'text-red-700'}`}>{message.text}</p>
  : null

/** The company's registration certificate: one PDF only reviewers open, so the business sees its name, not a link. */
export function ListingCertificateUpload({ opportunityId, certificate }: { opportunityId: string; certificate: ListingCertificate | null }) {
  const { message, pending, run, add } = useDocumentChanges(opportunityId, 'certificate')
  return (
    <div className="grid grid-cols-1 gap-3">
      {certificate ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-mist-200 px-3.5 py-2.5">
          <span className="flex min-h-10 min-w-0 flex-1 basis-48 items-center gap-2.5 font-semibold text-navy-950">
            <FileText aria-hidden="true" className="size-4 shrink-0 text-ocean-700" />
            <span className="truncate text-sm">{certificate.fileName}</span>
            <span className="shrink-0 text-xs font-normal text-muted">{fileSize(certificate.sizeBytes)}</span>
          </span>
          <button type="button" disabled={pending} onClick={() => run(() => removeListingDocumentAction(opportunityId, certificate.id))} className={secondaryButtonClass}>
            Remove<span className="sr-only"> {certificate.fileName}</span>
          </button>
        </div>
      ) : <AddPdf label="Add the registration certificate (PDF)" pending={pending} onFile={add} />}
      <Outcome message={message} />
    </div>
  )
}

/** Up to three private PDFs. Each one stays private until the business ticks "Show to members". */
export function ListingDocuments({ opportunityId, documents }: { opportunityId: string; documents: ListingDocument[] }) {
  const { message, pending, run, add } = useDocumentChanges(opportunityId, 'document')
  return (
    <div className="grid grid-cols-1 gap-3">
      {documents.length ? (
        <ul className="grid grid-cols-1 gap-2">
          {documents.map((document) => (
            <li key={document.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-mist-200 px-3.5 py-2.5">
              <a href={opportunityDocumentHref(document.id)} target="_blank" rel="noopener" className="flex min-h-10 min-w-0 flex-1 basis-48 items-center gap-2.5 font-semibold text-navy-950 underline-offset-2 hover:underline">
                <FileText aria-hidden="true" className="size-4 shrink-0 text-ocean-700" />
                <span className="truncate text-sm">{document.fileName}</span>
                <span className="shrink-0 text-xs font-normal text-muted">{fileSize(document.sizeBytes)}</span>
              </a>
              <label className="flex min-h-10 cursor-pointer items-center gap-2 text-sm text-navy-950">
                <input
                  type="checkbox"
                  checked={document.showToMembers}
                  disabled={pending}
                  onChange={(event) => { const show = event.target.checked; run(() => showListingDocumentAction(opportunityId, document.id, show)) }}
                  className="size-4 accent-ocean-700"
                />
                Show to members<span className="sr-only">: {document.fileName}</span>
              </label>
              <button type="button" disabled={pending} onClick={() => run(() => removeListingDocumentAction(opportunityId, document.id))} className={secondaryButtonClass}>
                Remove<span className="sr-only"> {document.fileName}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {documents.length < LIMITS.documents ? <AddPdf label="Add a document (PDF)" pending={pending} onFile={add} /> : null}
      <Outcome message={message} />
    </div>
  )
}
