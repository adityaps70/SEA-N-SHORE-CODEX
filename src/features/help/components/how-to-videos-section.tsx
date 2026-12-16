import {
  HOW_TO_VIDEOS_SECTION_ID,
  helpVideoAnchorId,
  helpVideoAssetPath,
  helpVideoIsoDuration,
  helpVideoSpokenLength,
  type HelpVideoSlot,
} from '../how-to-videos'

/**
 * The Help centre's "How-to videos" section: one card per configured video with its title, description, length
 * and an HTML5 player (controls, nothing loads until play is pressed, plays inline on phones, no autoplay).
 * Renders nothing when no video is configured.
 */
export function HowToVideosSection({ videos }: { videos: readonly HelpVideoSlot[] }) {
  if (!videos.length) return null

  return (
    <section
      id={HOW_TO_VIDEOS_SECTION_ID}
      aria-labelledby={`${HOW_TO_VIDEOS_SECTION_ID}-title`}
      className="scroll-mt-24 rounded-[1.75rem] border border-mist-100 bg-white p-5 shadow-[var(--shadow-card)] sm:p-8"
    >
      <p className="text-xs font-bold uppercase tracking-[0.16em] text-ocean-700">Videos</p>
      <h2 id={`${HOW_TO_VIDEOS_SECTION_ID}-title`} className="mt-2 text-2xl font-bold tracking-tight text-navy-950">How-to videos</h2>
      <p className="mt-2 text-sm leading-6 text-muted max-md:text-base">Short walk-throughs of common tasks. Each video starts only when you press play.</p>
      <ul className="mt-5 grid gap-4 sm:grid-cols-2">
        {videos.map((video) => (
          <HowToVideoCard key={video.slug} video={video} />
        ))}
      </ul>
    </section>
  )
}

function HowToVideoCard({ video }: { video: HelpVideoSlot }) {
  const anchor = helpVideoAnchorId(video.slug)
  const titleId = `${anchor}-title`
  const descriptionId = `${anchor}-description`
  const spokenLength = helpVideoSpokenLength(video.length)
  const src = helpVideoAssetPath(video.slug, 'video')

  return (
    <li id={anchor} className="min-w-0 scroll-mt-24 rounded-2xl border border-mist-200 bg-white p-4">
      <article aria-labelledby={titleId}>
        <video
          controls
          preload="none"
          playsInline
          poster={video.posterKey ? helpVideoAssetPath(video.slug, 'poster') : undefined}
          aria-labelledby={titleId}
          aria-describedby={descriptionId}
          width={1280}
          height={720}
          className="aspect-video h-auto w-full rounded-xl bg-navy-950"
        >
          <source src={src} type="video/mp4" />
          {video.captionsKey ? (
            <track kind="captions" src={helpVideoAssetPath(video.slug, 'captions')} srcLang="en" label="English" />
          ) : null}
          Your browser cannot play this video. <a href={src}>Open the video</a>.
        </video>
        <h3 id={titleId} className="mt-3 text-base font-semibold text-navy-950">{video.title}</h3>
        <p id={descriptionId} className="mt-1 text-sm leading-6 text-muted max-md:text-base">{video.description}</p>
        <p className="mt-2 text-xs font-semibold text-navy-800">
          <span className="sr-only">Length: {spokenLength}</span>
          <time aria-hidden="true" dateTime={helpVideoIsoDuration(video.length) ?? undefined}>{video.length}</time>
        </p>
      </article>
    </li>
  )
}
