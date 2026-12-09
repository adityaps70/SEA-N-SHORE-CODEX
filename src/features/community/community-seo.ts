import type { Metadata } from 'next'
import { indexableMetadata, metaDescription } from '@/lib/seo/meta'
import { groupHref, type PublicCommunityGroup } from './types'

/**
 * SEO round 1 (6b): search metadata for a public community's about page (/community/<slug>): the canonical
 * address (no ?tab=) and a plain-text description from what the moderators wrote. No people are named.
 */
export function communityMetadata(group: Pick<PublicCommunityGroup, 'slug' | 'name' | 'description'>): Metadata {
  const description = metaDescription(group.description) || `${group.name}, a maritime community on Sea N Shore.`
  return indexableMetadata({ title: group.name, description, path: groupHref(group.slug) })
}
