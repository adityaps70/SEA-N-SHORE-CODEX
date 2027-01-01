import Link from 'next/link'
import { primaryButtonClass } from '@/components/ui/interactive-styles'
import type { InterestedMember } from '../types'
import { BUSINESS_COPY, HELP_COPY, INTEREST_COPY, REQUESTS_COPY } from '../wording'
import { HelpLink } from './help-link'
import { InterestAnswerButtons } from './interest-answer-buttons'
import { PersonAvatar } from './person-avatar'
import { cardClass, shortDate } from './styles'

/** The members who asked about a listing, waiting ones first, with Accept and Decline. */
export function InterestedMembers({ listing, members, avatarUrls }: { listing: string; members: InterestedMember[]; avatarUrls: ReadonlyMap<string, string> }) {
  return (
    <section id="requests" aria-labelledby="requests-heading" className={cardClass}>
      <h2 id="requests-heading" className="text-base font-bold text-navy-950">{BUSINESS_COPY.requestsTitle} ({members.length})</h2>
      {members.length ? (
        <ul className="mt-2 divide-y divide-mist-100">
          {members.map((member) => (
            <li key={member.id} className="grid grid-cols-1 gap-3 py-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-start">
              <div className="flex min-w-0 gap-3">
                <PersonAvatar name={member.name} url={avatarUrls.get(member.id) ?? null} />
                <div className="min-w-0">
                  {member.slug
                    ? <Link href={`/people/${member.slug}`} className="font-semibold text-navy-950 underline-offset-2 hover:underline">{member.name}</Link>
                    : <span className="font-semibold text-navy-950">{member.name}</span>}
                  {member.headline ? <p className="truncate text-sm text-muted">{member.headline}</p> : null}
                  <p className="text-xs text-muted">Asked on {shortDate(member.createdAt)}</p>
                  {member.note ? <p className="mt-1.5 whitespace-pre-line break-words text-sm leading-6 text-ink">{member.note}</p> : null}
                </div>
              </div>
              {member.status === 'waiting'
                ? <InterestAnswerButtons interestId={member.id} memberName={member.name} />
                : member.conversationId
                  ? <Link href={`/messages/${member.conversationId}`} className={primaryButtonClass}>{INTEREST_COPY.openConversation}</Link>
                  : <p className="text-sm font-semibold text-muted">{REQUESTS_COPY.status[member.status]}{member.decidedAt ? ` on ${shortDate(member.decidedAt)}` : ''}</p>}
            </li>
          ))}
        </ul>
      ) : <p className="mt-2 text-sm text-muted">{BUSINESS_COPY.requestsEmpty}</p>}
      <p className="mt-2 border-t border-mist-100 pt-3 text-sm leading-6 text-muted"><HelpLink listing={listing} />. {HELP_COPY.text}</p>
    </section>
  )
}
