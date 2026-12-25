import Link from 'next/link'
import { Check, Handshake } from 'lucide-react'
import { buttonClass } from '@/components/ui/interactive-styles'
import { FREE_MEMBER_COPY } from '../wording'
import { cardClass } from './styles'

/** For a member without a paid plan: what the section is, and the plans. No listing, and not even whether one exists. */
export function FreeMemberPanel() {
  return (
    <section className={`${cardClass} sm:p-8`}>
      <Handshake aria-hidden="true" className="size-8 text-ocean-700" />
      <h2 className="mt-3 text-xl font-bold tracking-tight text-navy-950">{FREE_MEMBER_COPY.title}</h2>
      <p className="mt-2 max-w-2xl text-[15px] leading-6 text-ink">{FREE_MEMBER_COPY.text}</p>
      <ul className="mt-4 grid max-w-2xl gap-2">
        {FREE_MEMBER_COPY.points.map((point) => (
          <li key={point} className="flex gap-2.5 text-[15px] leading-6 text-ink"><Check aria-hidden="true" className="mt-1 size-4 shrink-0 text-emerald-700" />{point}</li>
        ))}
      </ul>
      <Link href="/plans" className={`${buttonClass({ size: 'md' })} mt-5 max-md:w-full`}>{FREE_MEMBER_COPY.link}</Link>
    </section>
  )
}
