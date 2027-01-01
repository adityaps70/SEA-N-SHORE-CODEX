import Link from '@/components/navigation/intent-link'
import { BRAND_ASSETS, BRAND_NAME } from './brand-assets'

type WordmarkProps = {
  compact?: boolean
  /** In the signed-in header and footer: home is the member's feed, not the landing page. */
  signedIn?: boolean
}

/**
 * The Sea N Shore logo as a link home. `compact` is the horizontal lockup used in headers
 * and footers; the default is the stacked logo used on auth and onboarding cards.
 * Members (`signedIn`) go to /home, everyone else to the landing page, which stays open to members who type the address.
 */
export function Wordmark({ compact = false, signedIn = false }: WordmarkProps) {
  const asset = compact ? BRAND_ASSETS.lockup : BRAND_ASSETS.stacked
  return (
    <Link
      href={signedIn ? '/home' : '/'}
      aria-label="Sea N Shore home"
      className="inline-flex shrink-0 items-center rounded-lg"
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- exact brand artwork at its intrinsic size, no optimizer needed */}
      <img
        src={asset.src}
        width={asset.width}
        height={asset.height}
        alt={BRAND_NAME}
        className={compact ? 'h-11 w-auto max-w-[220px] object-contain sm:max-w-[260px]' : 'h-24 w-auto max-w-full object-contain'}
      />
    </Link>
  )
}
