import { ExternalLink, FileText, Link2, Repeat2 } from 'lucide-react'
import { textLinkClass } from '@/components/ui/interactive-styles'
import { pluralize } from '@/lib/format'
import { linksInPost } from '../all-posts/links'
import type { AllPostsMediaView } from '../all-posts/media'
import type { AllPostsMediaItem, AllPostsPoll, AllPostsRow } from '../all-posts/repository'
import { AllPostsBody } from './all-posts-body'

/**
 * Admin › All posts: what a post contains, so it can be moderated from the list: the full text ("Show more" when
 * long), every photo at its own shape, videos with their poster and a player, documents, the poll, the links in the
 * text, and a reposted original inside its repost. File links are made on the server (all-posts/media.ts).
 */

const EXTERNAL = { target: '_blank', rel: 'noopener noreferrer nofollow' } as const

function documentType(mimeType: string) {
  if (mimeType === 'application/pdf') return 'PDF'
  return mimeType.split('/').pop()?.toUpperCase() ?? 'File'
}

function MediaList({ items, views }: { items: AllPostsMediaItem[]; views: ReadonlyMap<string, AllPostsMediaView> }) {
  const shown = items.flatMap((item) => views.get(item.id) ?? [])
  if (!shown.length) return null
  const images = shown.filter((view) => view.kind === 'image')
  const videos = shown.filter((view) => view.kind === 'video')
  const documents = shown.filter((view) => view.kind === 'document')
  return (
    <div className="mt-3 space-y-3">
      {images.length ? (
        <ul aria-label={pluralize(images.length, 'photo')} className="flex flex-wrap items-start gap-2">
          {images.map((image, index) => (
            <li key={image.id}>
              {image.thumbnailUrl ? (
                <a href={image.fullUrl ?? image.thumbnailUrl} {...EXTERNAL} className="block rounded-lg focus-visible:outline-2 focus-visible:outline-ocean-600" aria-label={`Open photo ${index + 1} full size`}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- a signed media link shown at its own shape (no crop), not optimised */}
                  <img
                    src={image.thumbnailUrl}
                    alt={image.altText ?? `Photo ${index + 1} in this post`}
                    loading="lazy"
                    decoding="async"
                    className="block h-auto max-h-60 w-auto max-w-full rounded-lg border border-mist-100 bg-mist-50 object-contain sm:max-w-80"
                  />
                </a>
              ) : (
                <span className="inline-flex min-h-16 items-center rounded-lg border border-dashed border-mist-200 px-3 text-xs text-muted">Photo unavailable</span>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {videos.map((video, index) => (
        <div key={video.id} className="max-w-lg">
          {video.url ? (
            <>
              <video
                controls
                playsInline
                preload="none"
                poster={video.posterUrl ?? undefined}
                aria-label={`Video ${index + 1} in this post`}
                className="block max-h-80 w-full rounded-lg bg-black"
              >
                <source src={video.url} type={video.mimeType} />
              </video>
              <a href={video.url} {...EXTERNAL} className={`mt-1 inline-flex items-center gap-1 text-sm ${textLinkClass}`}>
                <ExternalLink aria-hidden="true" className="size-3.5" /> Open video
              </a>
            </>
          ) : (
            <span className="inline-flex min-h-16 items-center rounded-lg border border-dashed border-mist-200 px-3 text-xs text-muted">Video unavailable</span>
          )}
        </div>
      ))}
      {documents.length ? (
        <ul aria-label={pluralize(documents.length, 'document')} className="space-y-1.5">
          {documents.map((document) => (
            <li key={document.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-mist-100 bg-mist-50 px-3 py-2 text-sm">
              <FileText aria-hidden="true" className="size-4 shrink-0 text-muted" />
              <span className="min-w-0 break-all font-semibold text-navy-950">{document.fileName ?? 'Untitled document'}</span>
              <span className="text-meta text-muted">
                {documentType(document.mimeType)}{document.pageCount ? ` · ${pluralize(document.pageCount, 'page')}` : ''}
              </span>
              {document.url ? (
                <a href={document.url} {...EXTERNAL} className={`inline-flex items-center gap-1 ${textLinkClass}`}>
                  <ExternalLink aria-hidden="true" className="size-3.5" /> Open
                </a>
              ) : (
                <span className="text-xs text-muted">Unavailable</span>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

function Poll({ poll }: { poll: AllPostsPoll }) {
  return (
    <div className="mt-3 max-w-lg rounded-lg border border-mist-100 px-3 py-2">
      <p className="text-xs font-bold uppercase tracking-[0.08em] text-muted">Poll · {pluralize(poll.totalVotes, 'vote')}</p>
      {poll.options.length ? (
        <ol className="mt-1.5 space-y-1 text-sm">
          {poll.options.map((option) => {
            const share = poll.totalVotes ? Math.round((option.votes / poll.totalVotes) * 100) : 0
            return (
              <li key={option.id} className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 break-words text-ink">{option.label}</span>
                <span className="shrink-0 text-meta text-muted">{pluralize(option.votes, 'vote')} · {share}%</span>
              </li>
            )
          })}
        </ol>
      ) : (
        <p className="mt-1 text-sm italic text-muted">No options stored.</p>
      )}
    </div>
  )
}

function Links({ body }: { body: string }) {
  const links = linksInPost(body)
  if (!links.length) return null
  return (
    <div className="mt-3">
      <p className="text-xs font-bold uppercase tracking-[0.08em] text-muted">{pluralize(links.length, 'link')} in this post</p>
      <ul className="mt-1 space-y-1 text-sm">
        {links.map((link) => (
          <li key={link.href} className="flex min-w-0 items-baseline gap-2">
            <Link2 aria-hidden="true" className="size-3.5 shrink-0 self-center text-muted" />
            <a href={link.href} {...EXTERNAL} className={`shrink-0 font-semibold ${textLinkClass}`}>{link.host}</a>
            <span className="min-w-0 truncate text-meta text-muted" title={link.text}>{link.text}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function AllPostsPostContent({
  post,
  views,
  formatTime,
}: {
  post: AllPostsRow
  views: ReadonlyMap<string, AllPostsMediaView>
  formatTime: (iso: string) => string
}) {
  const source = post.repostOf
  return (
    <>
      {post.body ? (
        <AllPostsBody text={post.body} />
      ) : post.postType === 'repost' ? (
        <p className="mt-2 text-sm italic text-muted">Repost without a comment.</p>
      ) : !post.media.length ? (
        <p className="mt-2 text-sm italic text-muted">No text.</p>
      ) : null}
      {post.poll ? <Poll poll={post.poll} /> : null}
      <MediaList items={post.media} views={views} />
      <Links body={post.body} />
      {post.postType === 'repost' ? (
        <section aria-label="Reposted post" className="mt-3 rounded-lg border border-mist-200 bg-mist-50/60 px-3 py-2">
          <p className="flex flex-wrap items-center gap-x-1.5 text-meta text-muted">
            <Repeat2 aria-hidden="true" className="size-3.5" />
            {source && !source.removed ? (
              <>
                Reposted from <span className="font-semibold text-navy-950">{source.author.fullName}</span>
                <span aria-hidden="true">·</span>
                <time dateTime={source.createdAt}>{formatTime(source.createdAt)}</time>
                {source.community ? <span>· Community: {source.community.name}{source.community.isPrivate ? ' (private)' : ''}</span> : null}
                {source.organization ? <span>· Organization: {source.organization.name}</span> : null}
              </>
            ) : source?.removed ? 'The original post was removed.' : 'The original post no longer exists.'}
          </p>
          {source && !source.removed ? (
            <>
              {source.body ? <AllPostsBody text={source.body} /> : null}
              {source.poll ? <Poll poll={source.poll} /> : null}
              <MediaList items={source.media} views={views} />
              <Links body={source.body} />
            </>
          ) : null}
        </section>
      ) : null}
    </>
  )
}
