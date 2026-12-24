import Link from 'next/link'
import { textLinkClass } from '@/components/ui/interactive-styles'
import { supportFormHref } from '../paths'
import { HELP_COPY } from '../wording'

/** Opens the site's support form with the listing's name filled in. `listing` is null when the viewer may not see it. */
export function HelpLink({ listing }: { listing: string | null }) {
  return (
    <Link href={supportFormHref(listing)} prefetch={false} className={textLinkClass}>
      {HELP_COPY.link}{listing ? <span className="sr-only"> about {listing}</span> : null}
    </Link>
  )
}
