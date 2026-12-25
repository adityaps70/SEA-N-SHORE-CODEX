import { ShieldCheck } from 'lucide-react'
import { CHECKED_BADGE } from '../wording'

export function CheckedBadge() {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-800">
      <ShieldCheck aria-hidden="true" className="size-3.5" /> {CHECKED_BADGE}
    </span>
  )
}

export function FeaturedBadge({ label }: { label: string }) {
  return <span className="inline-flex items-center whitespace-nowrap rounded-full bg-amber-100 px-2.5 py-1 text-xs font-bold text-amber-900">{label}</span>
}
