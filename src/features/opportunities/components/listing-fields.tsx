import type { ReactNode } from 'react'
import { FileText } from 'lucide-react'
import { textLinkClass } from '@/components/ui/interactive-styles'
import { OPPORTUNITY_TYPE_LABELS, rupeeRange } from '../options'
import { opportunityDocumentHref } from '../paths'
import { registrationLines, type Registration } from '../registration'
import type { ListingCertificate } from '../types'
import type { PublicListingContent } from '../sql'
import { FIELD_LABELS, MONEY_LABELS } from '../wording'
import { fileSize } from './styles'

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t border-mist-100 pt-4">
      <h3 className="text-sm font-bold text-navy-950">{title}</h3>
      <div className="mt-1.5 text-[15px] leading-6 text-ink">{children}</div>
    </section>
  )
}

const Text = ({ value }: { value: string }) => value
  ? <p className="whitespace-pre-line break-words">{value}</p>
  : <p className="text-muted">Not filled in.</p>

/** One step per line, whatever numbering the business typed in front of it. */
function steps(value: string) {
  return value.split('\n').map((line) => line.replace(/^\s*(?:\d{1,2}[.)]|[-•*])\s*/, '').trim()).filter(Boolean)
}

/**
 * Every field of a listing, in the order of the form. Members, the organization and the reviewers read the same
 * layout. `registration` (the number the business gave, and its certificate) is passed only where the viewer may see it, and
 * `openCertificate` only for a reviewer: the organization reads the certificate's name. `documentsNote` stands in for documents
 * the viewer may not open.
 */
export function ListingFields({ content, contact, registration, documents, documentsNote }: {
  content: PublicListingContent
  contact: ReactNode
  registration?: { given: Registration; certificate: ListingCertificate | null; openCertificate?: boolean }
  documents: Array<{ id: string; fileName: string; sizeBytes: number; showToMembers?: boolean }>
  documentsNote?: string | null
}) {
  const money = [
    [MONEY_LABELS.joiningFee, rupeeRange(content.joiningFeeFrom, content.joiningFeeTo)],
    [MONEY_LABELS.setupCost, rupeeRange(content.setupCostFrom, content.setupCostTo)],
    [MONEY_LABELS.yearlyCost, rupeeRange(content.yearlyCostFrom, content.yearlyCostTo)],
  ] as const
  const launch = steps(content.launchSteps)
  const numbers = registration ? registrationLines(registration.given) : []

  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
        <div><dt className="text-sm font-bold text-navy-950">{FIELD_LABELS.opportunityType}</dt><dd className="mt-0.5 text-[15px] text-ink">{OPPORTUNITY_TYPE_LABELS[content.opportunityType]}</dd></div>
        <div><dt className="text-sm font-bold text-navy-950">{FIELD_LABELS.sector}</dt><dd className="mt-0.5 text-[15px] text-ink">{content.sector || 'Not filled in.'}</dd></div>
        <div className="sm:col-span-2">
          <dt className="text-sm font-bold text-navy-950">{FIELD_LABELS.regions}</dt>
          <dd className="mt-1.5 flex flex-wrap gap-1.5">
            {content.regions.length ? content.regions.map((region) => (
              <span key={region} className="rounded-full bg-mist-100 px-3 py-1 text-sm text-navy-900">{region}</span>
            )) : <span className="text-[15px] text-muted">Not filled in.</span>}
          </dd>
        </div>
      </dl>
      <Section title={FIELD_LABELS.contactProfileId}>{contact}</Section>
      <Section title={FIELD_LABELS.trackRecord}><Text value={content.trackRecord} /></Section>
      <Section title={FIELD_LABELS.partnerGets}><Text value={content.partnerGets} /></Section>
      <Section title="Money asked">
        <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {money.map(([label, range]) => (
            <div key={label} className="rounded-xl bg-mist-50 px-3.5 py-2.5">
              <dt className="text-sm text-muted">{label}</dt>
              <dd className="mt-0.5 font-semibold text-navy-950">{range ?? 'Not given'}</dd>
            </div>
          ))}
        </dl>
        {content.moneyNote ? <p className="mt-2 whitespace-pre-line break-words">{content.moneyNote}</p> : null}
      </Section>
      <Section title={FIELD_LABELS.earningsModel}><Text value={content.earningsModel} /></Section>
      <Section title={FIELD_LABELS.launchSteps}>
        {launch.length ? <ol className="list-decimal space-y-1 pl-5">{launch.map((step, index) => <li key={index} className="break-words">{step}</li>)}</ol> : <Text value="" />}
      </Section>
      {registration ? (
        <Section title="Registration">
          <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {(numbers.length ? numbers : [[FIELD_LABELS.registrationNumber, 'Not given']]).map(([label, number]) => (
              <div key={label} className="min-w-0"><dt className="break-words text-sm text-muted">{label}</dt><dd className="break-all font-semibold text-navy-950">{number}</dd></div>
            ))}
            <div className="min-w-0 sm:col-span-2">
              <dt className="text-sm text-muted">{FIELD_LABELS.certificate}</dt>
              <dd className="break-words font-semibold text-navy-950">
                {!registration.certificate ? 'Not added'
                  : registration.openCertificate ? <a href={opportunityDocumentHref(registration.certificate.id)} target="_blank" rel="noopener" className={textLinkClass}>{registration.certificate.fileName}</a>
                    : registration.certificate.fileName}
              </dd>
            </div>
          </dl>
        </Section>
      ) : null}
      <Section title={FIELD_LABELS.documents}>
        {documents.length ? (
          <ul className="grid grid-cols-1 gap-2">
            {documents.map((document) => (
              <li key={document.id}>
                <a href={opportunityDocumentHref(document.id)} target="_blank" rel="noopener" className="flex min-h-11 items-center gap-3 rounded-xl border border-mist-200 bg-white px-3.5 py-2 transition hover:border-ocean-300 hover:bg-mist-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ocean-500">
                  <FileText aria-hidden="true" className="size-4 shrink-0 text-ocean-700" />
                  <span className="min-w-0 flex-1 truncate text-sm font-semibold text-navy-950">{document.fileName}</span>
                  {document.showToMembers === undefined ? null : <span className="shrink-0 text-xs font-semibold text-muted">{document.showToMembers ? 'Shown to members' : 'Private'}</span>}
                  <span className="shrink-0 text-xs text-muted">{fileSize(document.sizeBytes)}</span>
                </a>
              </li>
            ))}
          </ul>
        ) : <p className="text-muted">{documentsNote ?? 'No documents.'}</p>}
      </Section>
    </div>
  )
}
