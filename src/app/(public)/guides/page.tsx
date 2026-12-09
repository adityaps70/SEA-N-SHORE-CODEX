import type { Metadata } from 'next'
import Link from '@/components/navigation/intent-link'
import { guideCoverSrc } from '@/features/guides/guide-cover'
import { formatGuideDate, guidePath } from '@/features/guides/guide-policy'
import { GUIDES_INDEX_DESCRIPTION, GUIDES_INDEX_TITLE, guidesIndexMetadata } from '@/features/guides/guide-seo'
import { guidesRepository } from '@/features/guides/repository'

/** SEO round 1 (8): the public list of published guides. Open to everyone and indexable. */
export const metadata: Metadata = guidesIndexMetadata()

export default async function GuidesPage() {
  const guides = await guidesRepository.listPublished()
  const covers = await Promise.all(guides.map((guide) => guideCoverSrc(guide.coverPath)))

  return (
    <div className="mx-auto w-full max-w-page-narrow px-4 py-8 sm:px-6 lg:py-12">
      <header className="max-w-2xl">
        <h1 className="font-heading text-3xl font-bold tracking-tight text-navy-950 sm:text-4xl">{GUIDES_INDEX_TITLE}</h1>
        <p className="mt-3 text-base leading-7 text-muted">{GUIDES_INDEX_DESCRIPTION}</p>
      </header>
      {guides.length === 0 ? (
        <p className="mt-10 rounded-2xl border border-mist-100 bg-white p-6 text-base text-muted">
          The first guides are being written. Meanwhile, <Link href="/jobs" className="font-semibold text-ocean-700 underline">browse open maritime jobs</Link>.
        </p>
      ) : (
        <ul className="mt-8 grid gap-5 sm:grid-cols-2">
          {guides.map((guide, index) => (
            <li key={guide.id}>
              <article className="flex h-full flex-col overflow-hidden rounded-2xl border border-mist-100 bg-white">
                {covers[index] ? (
                  // eslint-disable-next-line @next/next/no-img-element -- signed CDN address of an admin-uploaded cover
                  <img src={covers[index]!} alt="" loading={index < 2 ? 'eager' : 'lazy'} className="aspect-[1200/630] w-full object-cover" />
                ) : null}
                <div className="flex flex-1 flex-col gap-2 p-5">
                  <h2 className="font-heading text-lg font-bold leading-snug text-navy-950">
                    <Link href={guidePath(guide.slug)} className="hover:underline">{guide.title}</Link>
                  </h2>
                  <p className="line-clamp-3 text-sm leading-6 text-muted">{guide.summary}</p>
                  {guide.publishedAt ? <p className="mt-auto pt-2 text-xs text-muted"><time dateTime={guide.publishedAt}>{formatGuideDate(guide.publishedAt)}</time></p> : null}
                </div>
              </article>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
