'use client'

import { useRouter } from 'next/navigation'
import { useId, useState, useTransition } from 'react'
import type { CrewActionResult } from '../crew-actions'
import { previewCrewCsvAction, sendCrewCsvAction, type CrewCsvPreview } from '../crew-import-actions'

/**
 * Company private training, part 3b: add staff from a CSV file. Upload a .csv or paste the rows, check the list (the
 * server marks each row OK or names one problem; nothing is sent), then send the invitations for the rows that are OK.
 */

const CSV_MAX_FILE_BYTES = 1024 * 1024
const CSV_MAX_PEOPLE = 500

const fieldClass = 'mt-1.5 w-full rounded-xl border border-mist-200 bg-white px-3 text-sm text-navy-950 outline-none focus:border-teal-500 focus:ring-2 focus:ring-teal-100'
const primaryButton = 'inline-flex min-h-11 items-center justify-center rounded-xl bg-navy-950 px-4 text-sm font-bold text-white transition hover:bg-navy-900 disabled:cursor-not-allowed disabled:opacity-60'
const secondaryButton = 'inline-flex min-h-11 items-center justify-center rounded-xl border border-mist-200 bg-white px-4 text-sm font-bold text-navy-950 transition hover:border-ocean-300 hover:bg-ocean-50 disabled:cursor-not-allowed disabled:opacity-60'

/** FileReader works in every browser we support (File.text() is missing on older ones). */
function readAsText(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
    reader.onerror = () => reject(reader.error)
    reader.readAsText(file)
  })
}

function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`
}

/** What the limits allow today, in plain words. */
function limitsLine(limits: CrewCsvPreview['limits']) {
  const daily = `You can send ${plural(limits.dailyLeft, 'more invitation', 'more invitations')} today (limit ${limits.dailyLimit} in 24 hours).`
  if (limits.staffLimit === null || limits.staffLeft === null) return daily
  return `${daily} Your staff limit is ${limits.staffLimit}: ${plural(limits.staffLeft, 'place is', 'places are')} left, counting people invited.`
}

export function CrewCsvPreviewTable({ preview }: { preview: CrewCsvPreview }) {
  const [problemsOnly, setProblemsOnly] = useState(false)
  const rows = problemsOnly ? preview.rows.filter((row) => row.error) : preview.rows
  const room = Math.min(preview.limits.dailyLeft, preview.limits.staffLeft ?? Number.POSITIVE_INFINITY)
  return (
    <div className="grid gap-3">
      <p role="status" className="text-sm font-semibold text-navy-950">
        {plural(preview.total, 'row', 'rows')}: {preview.ready} ready to invite, {plural(preview.withErrors, 'row has a problem', 'rows have a problem')}.
      </p>
      <p className="text-sm text-muted">{limitsLine(preview.limits)}</p>
      {preview.ready > room ? (
        <p role="alert" className="text-sm font-medium text-amber-900">
          Only {plural(room, 'invitation', 'invitations')} can be sent now. The first {room} ready {room === 1 ? 'row is' : 'rows are'} sent; you are told how many are left.
        </p>
      ) : null}
      {preview.withErrors ? (
        <label className="inline-flex items-center gap-2 text-sm text-navy-950">
          <input type="checkbox" className="size-4 accent-ocean-700" checked={problemsOnly} onChange={(event) => setProblemsOnly(event.target.checked)} />
          Show only rows with a problem
        </label>
      ) : null}
      <div className="max-h-96 overflow-auto rounded-xl border border-mist-200">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Rows in the file and whether each can be invited</caption>
          <thead className="sticky top-0 bg-mist-50 text-xs font-bold text-navy-900">
            <tr>
              <th scope="col" className="px-3 py-2">Row</th>
              <th scope="col" className="px-3 py-2">Email</th>
              <th scope="col" className="px-3 py-2">Rank</th>
              <th scope="col" className="px-3 py-2">Vessel</th>
              <th scope="col" className="px-3 py-2">Check</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-mist-100">
            {rows.map((row) => (
              <tr key={row.row} className={row.error ? 'bg-red-50/40' : undefined}>
                <td className="px-3 py-2 tabular-nums text-muted">{row.row}</td>
                <td className="max-w-56 truncate px-3 py-2 text-navy-950">{row.email || <span className="text-muted">(empty)</span>}</td>
                <td className="max-w-40 truncate px-3 py-2 text-navy-950">{row.rank ?? ''}</td>
                <td className="max-w-40 truncate px-3 py-2 text-navy-950">{row.vessel ?? ''}</td>
                <td className="px-3 py-2">
                  {row.error
                    ? <span className="font-medium text-red-700">{row.error}</span>
                    : <span className="font-semibold text-emerald-800">OK</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

export function CrewCsvImport({ companyId, disabled }: { companyId: string; disabled?: boolean }) {
  const id = useId()
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [text, setText] = useState('')
  const [fileName, setFileName] = useState<string | null>(null)
  const [checkedText, setCheckedText] = useState<string | null>(null)
  const [preview, setPreview] = useState<CrewCsvPreview | null>(null)
  const [result, setResult] = useState<CrewActionResult | null>(null)

  function reset(nextText: string, nextFile: string | null) {
    setText(nextText)
    setFileName(nextFile)
    setPreview(null)
    setCheckedText(null)
  }

  async function readFile(file: File | undefined) {
    setResult(null)
    if (!file) return
    if (file.size > CSV_MAX_FILE_BYTES) {
      reset('', null)
      setResult({ ok: false, error: `This file is larger than 1 MB. Add up to ${CSV_MAX_PEOPLE} people at a time.` })
      return
    }
    try {
      reset(await readAsText(file), file.name)
    } catch {
      reset('', null)
      setResult({ ok: false, error: 'We could not read this file. Save it as CSV and try again.' })
    }
  }

  function check() {
    setResult(null)
    const sent = text
    startTransition(async () => {
      const outcome = await previewCrewCsvAction(companyId, sent).catch(() => ({ ok: false as const, error: 'Something went wrong. Please try again.' }))
      if (outcome.ok) {
        setPreview(outcome.preview)
        setCheckedText(sent)
      } else {
        setPreview(null)
        setResult(outcome)
      }
    })
  }

  function send() {
    if (checkedText === null) return
    const sent = checkedText
    startTransition(async () => {
      const outcome = await sendCrewCsvAction(companyId, sent).catch(() => ({ ok: false as const, error: 'Something went wrong. Please try again.' }))
      setResult(outcome)
      if (outcome.ok) {
        reset('', null)
        router.refresh()
      }
    })
  }

  return (
    <div className="grid gap-3">
      <p className="text-sm text-muted">
        Columns: email, rank, vessel. A header row is optional. Up to {CSV_MAX_PEOPLE} people per file. You see every row before anything is sent.
      </p>
      <label className="block text-sm font-semibold text-navy-950" htmlFor={`${id}-file`}>
        CSV file
        <input
          id={`${id}-file`}
          type="file"
          accept=".csv,text/csv"
          className="mt-1.5 block w-full text-sm text-navy-950 file:mr-3 file:min-h-10 file:rounded-xl file:border file:border-mist-200 file:bg-white file:px-3 file:font-bold"
          onChange={(event) => { void readFile(event.target.files?.[0]) }}
        />
        {fileName ? <span className="mt-1 block text-xs font-normal text-muted">Loaded {fileName}. You can also edit the rows below.</span> : null}
      </label>
      <label className="block text-sm font-semibold text-navy-950" htmlFor={`${id}-rows`}>
        Or paste the rows
        <textarea
          id={`${id}-rows`}
          className={`${fieldClass} min-h-28 py-2.5 font-mono text-xs`}
          value={text}
          onChange={(event) => reset(event.target.value, fileName)}
          placeholder={'email,rank,vessel\ncrew.member@example.com,Second Officer,MT Ocean Star'}
        />
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={secondaryButton} disabled={pending || disabled || !text.trim()} onClick={check}>
          {pending && !preview ? 'Checking…' : 'Check the list'}
        </button>
        {preview ? (
          <button type="button" className={primaryButton} disabled={pending || disabled || !preview.ready} onClick={send}>
            {pending ? 'Sending…' : preview.ready ? `Send ${plural(preview.ready, 'invitation', 'invitations')}` : 'Send invitations'}
          </button>
        ) : null}
      </div>
      {result ? (
        result.ok
          ? <p role="status" className="text-sm font-medium text-emerald-800">{result.message}</p>
          : <p role="alert" className="text-sm font-medium text-red-700">{result.error}</p>
      ) : null}
      {preview ? <CrewCsvPreviewTable preview={preview} /> : null}
    </div>
  )
}
