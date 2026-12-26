import { CirclePlay } from 'lucide-react'
import Link from '@/features/app-view/app-view-link'
import { FaqSearch } from '@/components/marketing/faq/faq-search'
import { JumpToChips } from '@/components/marketing/jump-to-chips'
import { MainLandmark } from '@/components/layout/main-landmark'
import { buttonClass } from '@/components/ui/interactive-styles'
import { cn } from '@/lib/cn'
import { faqJsonLd, jsonLdScript, type FaqGroup } from '@/components/marketing/faq/faq-data'
import { HowToVideosSection } from '@/features/help/components/how-to-videos-section'
import { HOW_TO_VIDEOS_LINK, HOW_TO_VIDEOS_SECTION_ID, type HelpVideoSlot } from '@/features/help/how-to-videos'
import { SUPPORT_EMAIL } from '@/components/navigation/social-links'
import { BUSINESS, OPERATOR_LINE, telHref } from '@/config/business'
import type { HelpTopic } from './help-data'

/**
 * Help, as shown on /help (every topic and question) and in the app view (/app-view/help, only those about free
 * features: src/features/app-view/help-filter.ts). How-to videos are passed only on /help. One component, so the wording is the same in both. Links go through
 * the app-view-aware link, which is the site's normal link on the website.
 */
export function HelpContent({ groups, topics, videos = [] }: { groups: FaqGroup[]; topics: HelpTopic[]; videos?: readonly HelpVideoSlot[] }) {
  const supportEmail = SUPPORT_EMAIL.trim()

  return (
    <MainLandmark className="px-4 py-8 sm:px-6 sm:py-12 max-md:py-4">
      <JumpToChips
        links={[
          { href: '#topics', label: 'Topics' },
          ...(videos.length ? [{ href: `#${HOW_TO_VIDEOS_SECTION_ID}`, label: 'How-to videos' }] : []),
          ...groups.map((group) => ({ href: `#faq-${group.id}`, label: group.title })),
          { href: '#contact', label: 'Contact support' },
        ]}
      />
      <section className="mx-auto grid max-w-page-narrow gap-5">
        <div className="rounded-[1.75rem] border border-mist-100 bg-white p-6 shadow-[var(--shadow-card)] sm:p-8 max-md:p-5">
          <p className="text-xs font-bold uppercase tracking-[0.16em] text-ocean-700 max-md:hidden">Help</p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight text-navy-950 max-md:mt-0 max-md:text-2xl">Get help with your Sea N Shore account and professional activity.</h1>
          <p className="mt-4 text-sm leading-7 text-muted max-md:text-base">
            Start with the topic below that matches what you are trying to do. Most pages also explain what to do next beside the action itself, including when something could not be saved.
          </p>
        </div>

        <ul id="topics" className="grid scroll-mt-24 gap-3 sm:grid-cols-2">
          {topics.map((topic) => (
            <li key={topic.title} className="rounded-2xl border border-mist-100 bg-white p-4">
              <p className="font-semibold text-navy-950">{topic.title}</p>
              <p className="mt-1 text-sm leading-6 text-muted max-md:text-base">{topic.body}</p>
              <Link href={topic.href} className="mt-2 inline-flex min-h-9 items-center text-sm font-semibold text-ocean-700 hover:text-navy-950 max-md:min-h-11 max-md:text-base">
                {topic.cta} →
              </Link>
            </li>
          ))}
        </ul>

        <HowToVideosSection videos={videos} />

        <section id="faq" aria-labelledby="faq-title" className="scroll-mt-24 rounded-[1.75rem] border border-mist-100 bg-white p-5 shadow-[var(--shadow-card)] sm:p-8">
          <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(faqJsonLd(groups.flatMap((group) => group.items))) }} />
          <p className="text-xs font-bold uppercase tracking-[0.16em] text-ocean-700">FAQ</p>
          <h2 id="faq-title" className="mt-2 text-2xl font-bold tracking-tight text-navy-950">Frequently asked questions</h2>
          {videos.length ? (
            <a href={HOW_TO_VIDEOS_LINK.href} className="mt-3 inline-flex min-h-11 items-center gap-1.5 text-[15px] font-bold text-ocean-700 hover:text-navy-950 hover:underline">
              <CirclePlay aria-hidden="true" className="size-5 shrink-0" />
              {HOW_TO_VIDEOS_LINK.label}
            </a>
          ) : null}
          {/* Phones use the "Jump to" chips at the top of the page instead. */}
          <nav aria-label="FAQ topics" className="mt-4 max-md:hidden">
            <ul className="flex flex-wrap gap-2">
              {groups.map((group) => (
                <li key={group.id}>
                  <a href={`#faq-${group.id}`} className="inline-flex min-h-9 items-center rounded-full border border-mist-200 bg-mist-50 px-3 text-sm font-semibold text-navy-900 transition-colors hover:border-ocean-300 hover:bg-white">
                    {group.title}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
          {/* Round H (H7): search the questions in the browser; every question is listed without JavaScript. */}
          <FaqSearch groups={groups} />
        </section>

        <div id="contact" className="scroll-mt-24 rounded-2xl border border-mist-100 bg-white p-5">
          <h2 className="text-lg font-semibold text-navy-950">Contact support</h2>
          {supportEmail ? (
            <p className="mt-2 text-sm leading-6 text-muted max-md:text-base">
              Email <a href={`mailto:${supportEmail}`} className="font-semibold text-ocean-700 hover:underline">{supportEmail}</a>
              {BUSINESS.phone.display ? (
                <> or call <a href={telHref(BUSINESS.phone.tel)} className="font-semibold text-ocean-700 hover:underline">{BUSINESS.phone.display}</a></>
              ) : null}
              {BUSINESS.supportHours ? <> ({BUSINESS.supportHours})</> : null}. Include the page, what you were trying to do and any message you saw — and the order ID for a payment question — so we can help faster. We reply {BUSINESS.responseTime}.
            </p>
          ) : (
            <p className="mt-2 text-sm leading-6 text-muted max-md:text-base">
              A dedicated support inbox is being set up and will be listed here. Until then, use the Report option on the affected content for safety or content issues, and check the topics above for account tasks.
            </p>
          )}
          {/* Round H (H7): the Contact page form, and the signed-in list of requests sent with it. */}
          <div className="mt-3 flex flex-wrap gap-2">
            <Link href="/contact#contact-form" className={cn(buttonClass({ variant: 'primary', size: 'sm' }), 'rounded-lg px-3 max-md:min-h-11')}>
              Contact support
            </Link>
            <Link href="/help/requests" className={cn(buttonClass({ variant: 'secondary', size: 'sm' }), 'rounded-lg px-3 max-md:min-h-11')}>
              My requests
            </Link>
            <Link href="/contact" className="inline-flex min-h-10 cursor-pointer items-center rounded-lg border border-mist-200 bg-white px-3 text-sm font-semibold text-navy-900 transition-colors hover:border-ocean-300 hover:bg-mist-50 max-md:min-h-11">
              Contact us
            </Link>
          </div>
          <p className="mt-4 text-xs text-muted">{OPERATOR_LINE}</p>
        </div>
      </section>
    </MainLandmark>
  )
}
