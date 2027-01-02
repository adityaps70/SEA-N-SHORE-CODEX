import type { FeedAuthor, FeedComment, FeedPost } from './types'

/**
 * The "Founding Member" badge on post and comment authors (owner, 28 Dec 2026). The holders are looked up once per page
 * for every author on it (post, reposted original, comments and replies); a failed lookup shows no badges.
 */

export type LoadFoundingBadges = (profileIds: string[]) => Promise<Set<string>>

function commentAuthorIds(comments: readonly FeedComment[] | undefined): string[] {
  return (comments ?? []).flatMap((comment) => [comment.author.id, ...commentAuthorIds(comment.replies)])
}

export function feedPostAuthorIds(posts: readonly FeedPost[]): string[] {
  return [...new Set(posts.flatMap((post) => [
    post.author.id,
    ...(post.repostOf ? [post.repostOf.author.id] : []),
    ...commentAuthorIds(post.comments),
  ]))]
}

function badged(author: FeedAuthor, holders: ReadonlySet<string>): FeedAuthor {
  return holders.has(author.id) ? { ...author, foundingMember: true } : author
}

function badgeComments(comments: FeedComment[], holders: ReadonlySet<string>): FeedComment[] {
  return comments.map((comment) => ({
    ...comment,
    author: badged(comment.author, holders),
    ...(comment.replies ? { replies: badgeComments(comment.replies, holders) } : {}),
  }))
}

export function withFoundingBadges(posts: FeedPost[], holders: ReadonlySet<string>): FeedPost[] {
  if (!holders.size) return posts
  return posts.map((post) => ({
    ...post,
    author: badged(post.author, holders),
    ...(post.repostOf ? { repostOf: { ...post.repostOf, author: badged(post.repostOf.author, holders) } } : {}),
    comments: badgeComments(post.comments, holders),
  }))
}

export async function applyFoundingBadges(posts: FeedPost[], load: LoadFoundingBadges): Promise<FeedPost[]> {
  if (!posts.length) return posts
  let holders: Set<string>
  try {
    holders = await load(feedPostAuthorIds(posts))
  } catch {
    return posts
  }
  return withFoundingBadges(posts, holders)
}
