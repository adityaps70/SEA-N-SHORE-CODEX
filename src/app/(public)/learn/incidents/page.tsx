import { MainLandmark } from '@/components/layout/main-landmark'
import type { Metadata } from 'next'
import { cache } from 'react'
import Link from '@/components/navigation/intent-link'
import { ArrowLeft, Ship } from 'lucide-react'
import { jsonLdScript } from '@/components/marketing/faq/faq-data'
import { IncidentCard } from '@/features/learning/components/incident-card'
import { incidentRepository } from '@/features/learning/incident-repository'
import { incidentListJsonLd, incidentsIndexMetadata, INCIDENTS_DESCRIPTION } from '@/features/learning/incident-seo'

/**
 * Incidents (owner, 26 Dec): every published incident, newest first (by published date), as small cards. Public:
 * anyone can read it; it is indexed once at least one incident is published.
 */
const listIncidents = cache(() => incidentRepository.listIncidentCards())

export async function generateMetadata(): Promise<Metadata> {
  return incidentsIndexMetadata((await listIncidents()).length > 0)
}

export default async function IncidentsPage() {
  const incidents = await listIncidents()
  return (
    <MainLandmark className="mx-auto w-full max-w-page-wide">
      {incidents.length ? <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(incidentListJsonLd(incidents)) }} /> : null}
      <Link href="/learn" className="inline-flex min-h-11 items-center gap-2 text-sm font-bold text-ocean-700 hover:underline">
        <ArrowLeft aria-hidden="true" className="size-4" /> Learn
      </Link>
      <header className="mt-1 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-page-title font-bold text-navy-950">Incident Investigation</h1>
          <p className="mt-1 max-w-2xl text-sm leading-6 text-muted">{INCIDENTS_DESCRIPTION}</p>
        </div>
        {incidents.length ? <p className="text-sm font-semibold text-muted">{incidents.length} {incidents.length === 1 ? 'incident' : 'incidents'}</p> : null}
      </header>

      {incidents.length ? (
        <ul aria-label="Incident Investigation" className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {incidents.map((incident) => <li key={incident.id}><IncidentCard incident={incident} headingLevel="h2" /></li>)}
        </ul>
      ) : (
        <div className="mt-6 rounded-2xl border border-mist-200 bg-white p-8 text-center">
          <span className="mx-auto grid size-12 place-items-center rounded-2xl bg-teal-50 text-teal-800"><Ship aria-hidden="true" className="size-5" /></span>
          <h2 className="mt-4 text-xl font-bold text-navy-950">No incidents published yet.</h2>
          <p className="mx-auto mt-2 max-w-xl text-sm leading-6 text-muted">Short videos on real incidents at sea will appear here once they are reviewed.</p>
        </div>
      )}
    </MainLandmark>
  )
}
