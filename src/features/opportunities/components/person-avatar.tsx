import { MediaImage } from '@/components/ui/media-image'
import { avatarPx, avatarSizes } from '@/lib/images/media-image-source'
import { nameInitials } from '@/features/profiles/display-name'

/** Round profile photo with initials when there is none. The name is always written next to it. */
export function PersonAvatar({ name, url, className = 'size-11' }: { name: string; url: string | null; className?: string }) {
  const initials = (
    <span aria-hidden="true" className={`${className} grid shrink-0 place-items-center rounded-full bg-mist-100 text-xs font-bold text-navy-950`}>{nameInitials(name)}</span>
  )
  if (!url) return initials
  const pixels = avatarPx(className, 44)
  return <MediaImage avatar src={url} alt="" width={pixels} height={pixels} sizes={avatarSizes(className, 44)} className={`${className} shrink-0 rounded-full bg-mist-100 object-cover`} fallback={initials} />
}
