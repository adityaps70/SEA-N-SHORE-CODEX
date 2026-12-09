import type { Metadata } from 'next'
import { getVerifiedUser } from '@/features/auth/queries'
import { communityMetadata } from '@/features/community/community-seo'
import { communityRepository } from '@/features/community/repository'
import { PublicCommunityPage } from './public-page'
import { SignedInCommunityPage, signedInCommunityMetadata } from './signed-in-page'

/**
 * SEO round 1 (6b): /community/<slug> opens for everyone. A signed-in member gets the full page (posts,
 * members, moderators, join and moderation tools), exactly as before; a visitor gets the about page of a
 * public community and nothing else. /community and /community/new stay in the signed-in (app) group.
 */
type PageProps = {
  params: Promise<{ slug: string }>
  searchParams?: Promise<{ tab?: string | string[]; q?: string | string[]; requests?: string | string[]; edit?: string | string[]; mediaUpload?: string | string[] }>
}

export async function generateMetadata({ params }: Pick<PageProps, 'params'>): Promise<Metadata> {
  const viewer = await getVerifiedUser().catch(() => null)
  if (viewer) return signedInCommunityMetadata({ params })
  const { slug } = await params
  // A visitor never learns the name of a private or archived community (the page is not found).
  const group = await communityRepository.getPublicBySlug(slug).catch(() => null)
  if (!group) return { title: 'Group' }
  return communityMetadata(group)
}

export default async function CommunityPage(props: PageProps) {
  const viewer = await getVerifiedUser()
  // Server components without hooks: rendered here so each variant's data load (and not-found) runs in this request.
  if (viewer) return await SignedInCommunityPage(props)
  return await PublicCommunityPage({ params: props.params })
}
