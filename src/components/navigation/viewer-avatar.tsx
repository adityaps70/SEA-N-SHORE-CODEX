import { avatarPx, avatarSizes } from '@/lib/images/media-image-source'
import { MediaImage } from '@/components/ui/media-image'
import { nameInitials } from '@/features/profiles/display-name'

export type HeaderViewer = {
  name: string
  avatarUrl?: string | null
  /** Shown in the phone side drawer header. */
  headline?: string | null
  organization?: string | null
  location?: string | null
  /** 0–100, the same score as the Home profile card; null when it could not be worked out. */
  profileCompletion?: number | null
}

/** The top bar's initials: the profile page's rule (features/profiles/display-name.ts › nameInitials). */
export function viewerInitials(name: string) {
  return nameInitials(name)
}

export function ViewerAvatar({ viewer, className = 'size-8' }: { viewer: HeaderViewer; className?: string }) {
  const fallback = (
    <span
      aria-hidden="true"
      className={`${className} grid shrink-0 place-items-center rounded-full bg-navy-950 ${/(^|\s)text-(xs|sm|base|lg|xl)\b/.test(className) ? '' : 'text-[11px]'} font-bold text-white`}
    >
      {viewerInitials(viewer.name)}
    </span>
  )
  if (viewer.avatarUrl) {
    const px = avatarPx(className, 32)
    return (
      <MediaImage
        avatar
        src={viewer.avatarUrl}
        alt=""
        width={px}
        height={px}
        sizes={avatarSizes(className, 32)}
        loading="eager"
        className={`${className} shrink-0 rounded-full object-cover`}
        fallback={fallback}
      />
    )
  }
  return fallback
}
