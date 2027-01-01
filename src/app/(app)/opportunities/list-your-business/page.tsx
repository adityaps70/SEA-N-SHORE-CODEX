import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { ArrowLeft, ChevronRight, Handshake, Plus } from 'lucide-react'
import { MobilePageBar } from '@/components/navigation/mobile-page-bar'
import { backLinkClass, buttonClass, textLinkClass } from '@/components/ui/interactive-styles'
import { getAccessContext } from '@/features/access/server'
import { cardClass } from '@/features/opportunities/components/styles'
import { managedOrganizations } from '@/features/opportunities/list-your-business'
import { OPPORTUNITIES_PATH } from '@/features/opportunities/paths'
import { requireOpportunitiesPage } from '@/features/opportunities/server'
import { LIST_BUSINESS_COPY } from '@/features/opportunities/wording'
import { registerOrganizationHref } from '@/features/profiles/organization-link'

export const metadata: Metadata = { title: LIST_BUSINESS_COPY.button, robots: { index: false, follow: false } }
export const dynamic = 'force-dynamic'

/** Straight on for a member with one organization; a choice for several; how to start for none. No plan is needed. */
export default async function ListYourBusinessPage() {
  const user = await requireOpportunitiesPage()
  const access = await getAccessContext(user.id)
  if (!access.accountActive) notFound()
  const organizations = await managedOrganizations(access)
  if (organizations.length === 1) redirect(organizations[0]!.href)

  return (
    <div className="mx-auto w-full max-w-page-narrow space-y-4">
      <MobilePageBar backHref={OPPORTUNITIES_PATH} title={LIST_BUSINESS_COPY.button} />
      <header className="max-md:hidden">
        <Link href={OPPORTUNITIES_PATH} className={backLinkClass}><ArrowLeft aria-hidden="true" className="size-4" /> All opportunities</Link>
        <h1 className="mt-3 text-2xl font-bold tracking-tight text-navy-950">{LIST_BUSINESS_COPY.button}</h1>
      </header>

      {organizations.length ? (
        <section className={cardClass}>
          <h2 className="text-base font-bold text-navy-950">{LIST_BUSINESS_COPY.chooseTitle}</h2>
          <p className="mt-1 text-sm leading-6 text-muted">{LIST_BUSINESS_COPY.chooseText}</p>
          <ul className="mt-4 grid grid-cols-1 gap-2">
            {organizations.map((organization) => (
              <li key={organization.id}>
                <Link href={organization.href} className="flex min-h-14 items-center gap-3 rounded-xl border border-mist-200 bg-white px-4 py-2.5 transition hover:border-ocean-300 hover:bg-mist-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ocean-500">
                  <span className="min-w-0 flex-1">
                    <span className="block break-words font-semibold text-navy-950">{organization.name}</span>
                    <span className={`block text-sm ${organization.canList ? 'text-emerald-800' : 'text-amber-900'}`}>{organization.canList ? LIST_BUSINESS_COPY.verified : LIST_BUSINESS_COPY.notVerified}</span>
                  </span>
                  <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted" />
                </Link>
              </li>
            ))}
          </ul>
          <Link href={registerOrganizationHref()} className={`${textLinkClass} mt-4 inline-flex min-h-11 items-center gap-2 text-sm`}><Plus aria-hidden="true" className="size-4" /> {LIST_BUSINESS_COPY.registerAnother}</Link>
        </section>
      ) : (
        <section className={`${cardClass} sm:p-8`}>
          <Handshake aria-hidden="true" className="size-8 text-ocean-700" />
          <h2 className="mt-3 text-xl font-bold tracking-tight text-navy-950">{LIST_BUSINESS_COPY.noneTitle}</h2>
          <p className="mt-2 max-w-2xl text-[15px] leading-6 text-ink">{LIST_BUSINESS_COPY.noneText}</p>
          <ol className="mt-4 grid max-w-2xl list-decimal gap-2 pl-5 text-[15px] leading-6 text-ink">
            {LIST_BUSINESS_COPY.steps.map((step) => <li key={step}>{step}</li>)}
          </ol>
          <Link href={registerOrganizationHref()} className={`${buttonClass({ size: 'md' })} mt-5 max-md:w-full`}>{LIST_BUSINESS_COPY.register}</Link>
        </section>
      )}
    </div>
  )
}
