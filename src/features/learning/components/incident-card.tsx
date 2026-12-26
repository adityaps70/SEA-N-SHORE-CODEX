import Image from 'next/image'
// Prefetch on intent only, as the course cards (round P3).
import Link from '@/components/navigation/intent-link'
import { Play } from 'lucide-react'
import { incidentPath } from '../course-categories'
import { incidentPlaceMonth } from '../incident-facts'
import type { IncidentCardData } from '../incident-repository'

/**
 * Incidents (owner's mockup, 26 Dec): the small incident card. Only the cover (16:9) with a play button and the
 * minutes, the incident type, the title (two lines at most) and the place and month. The whole card is one link.
 * Not the course card: no level, format, language, price, publisher or outcomes.
 */
export function IncidentCard({ incident, headingLevel = 'h3' }: { incident: IncidentCardData; headingLevel?: 'h2' | 'h3' }) {
  const placeMonth = incidentPlaceMonth(incident.facts)
  const Heading = headingLevel
  const label = [incident.title, incident.facts.incidentType, placeMonth, incident.minutes ? `${incident.minutes} min video` : null].filter(Boolean).join(', ')
  return (
    <article className="group h-full">
      <Link
        href={incidentPath(incident.slug)}
        aria-label={label}
        className="flex h-full flex-col overflow-hidden rounded-2xl border border-mist-200 bg-white transition hover:border-teal-200 hover:shadow-[var(--shadow-card)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ocean-500"
      >
        <span className="relative block aspect-video overflow-hidden bg-gradient-to-br from-navy-950 via-navy-900 to-teal-800">
          {incident.thumbnailPath ? (
            <Image
              unoptimized
              fill
              sizes="(min-width: 1280px) 25vw, (min-width: 768px) 33vw, 80vw"
              src={`/api/learning-media/${incident.thumbnailPath}`}
              alt=""
              className="object-cover transition duration-300 group-hover:scale-[1.02]"
            />
          ) : null}
          <span aria-hidden="true" className="absolute left-1/2 top-1/2 grid size-11 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-navy-950/85 text-white shadow-md">
            <Play className="ml-0.5 size-5 fill-current" />
          </span>
          {incident.minutes ? (
            <span data-testid="incident-minutes" className="absolute bottom-2 right-2 rounded-md bg-navy-950/90 px-1.5 py-0.5 text-meta font-semibold text-white">
              {incident.minutes} min
            </span>
          ) : null}
        </span>
        <span className="flex flex-1 flex-col px-4 pb-4 pt-3">
          {incident.facts.incidentType ? <span className="text-meta font-bold text-amber-800">{incident.facts.incidentType}</span> : null}
          <Heading className="mt-0.5 line-clamp-2 text-[15px] font-bold leading-snug text-navy-950">{incident.title}</Heading>
          {placeMonth ? <span className="mt-1 text-meta text-muted">{placeMonth}</span> : null}
        </span>
      </Link>
    </article>
  )
}
