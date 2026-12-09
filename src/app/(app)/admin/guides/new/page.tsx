import type { Metadata } from 'next'
import Link from 'next/link'
import { AdminPageHeader } from '@/features/admin/components/admin-ui'
import { requireAdminAccess } from '@/features/admin/admin-access'
import { GuideForm } from '@/features/guides/components/guide-form'
import { siteOrigin } from '@/lib/site-url'

export const metadata: Metadata = { title: 'New guide · Admin' }
export const dynamic = 'force-dynamic'

const EMPTY = { title: '', slug: '', summary: '', bodyHtml: '', coverPath: '', coverAlt: '', relatedLinks: '' }

/** SEO round 1 (8): Admin › Guides › New. Saved as a draft; published from its edit page. */
export default async function AdminNewGuidePage() {
  await requireAdminAccess('platform')
  return (
    <div className="w-full max-w-4xl space-y-5">
      <Link href="/admin/guides" className="text-sm font-semibold text-ocean-700 hover:underline">← All guides</Link>
      <AdminPageHeader title="New guide" description="Saved as a draft. Only administrators see it until you publish it." />
      <GuideForm guideId={null} initial={EMPTY} coverSrc={null} slugLocked={false} siteOrigin={siteOrigin()} />
    </div>
  )
}
