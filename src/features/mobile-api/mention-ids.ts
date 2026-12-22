import type { ZodError } from 'zod'

/**
 * Mobile app (API v1), batch 6: the "@" tags the app sends with a post, repost or comment. The app sends the ids of
 * the members (`mentionProfileIds`) and organization pages (`organizationMentionIds`) it tagged, from GET /mentions,
 * and they go through the website's own rules: its input schemas (at most 20 of each, ids only) and its services,
 * which keep only members the writer may tag (no blocks, active accounts) and mentionable organizations, and notify
 * them. Editing keeps a tag while its "@Name" is still in the text, as the website's editor does; the ids the app sends
 * with an edit are the tags it added.
 */
export type MentionIds = { mentionProfileIds: string[]; organizationMentionIds: string[] }

const MENTION_FIELDS = new Set(['mentionProfileIds', 'organizationMentionIds'])

/** The website's words when the tags are refused: too many, or not ids. Null when the tags were not the problem. */
export function mentionIssueMessage(issues: ZodError['issues']): string | null {
  const issue = issues.find((item) => MENTION_FIELDS.has(String(item.path[0])))
  if (!issue) return null
  return issue.code === 'too_big' ? issue.message : 'Tag the people and organizations again.'
}

/** The website's limit on each list (features/feed/schemas.ts), and its words; mention-writes.test.ts keeps them equal. */
export const MENTION_LIMIT = 20
export const TOO_MANY_MEMBERS = 'Mention no more than 20 members.'
export const TOO_MANY_ORGANIZATIONS = 'Tag no more than 20 organizations.'

/**
 * After an edit merges the kept tags (the website's own records) with the ones the app added (already checked by the
 * website's schema), only the limit can be broken: its words, or null.
 */
export function mentionLimitMessage(ids: MentionIds): string | null {
  if (ids.mentionProfileIds.length > MENTION_LIMIT) return TOO_MANY_MEMBERS
  if (ids.organizationMentionIds.length > MENTION_LIMIT) return TOO_MANY_ORGANIZATIONS
  return null
}

/** The tags kept from before an edit, then the ones the app added, each once. */
export function mergedMentions(kept: MentionIds, added: MentionIds): MentionIds {
  return {
    mentionProfileIds: [...new Set([...kept.mentionProfileIds, ...added.mentionProfileIds])],
    organizationMentionIds: [...new Set([...kept.organizationMentionIds, ...added.organizationMentionIds])],
  }
}

/** The tags for a service call that takes them only when there are some (as the website sends none for none). */
export function mentionFields(ids: MentionIds): Partial<MentionIds> {
  return {
    ...(ids.mentionProfileIds.length ? { mentionProfileIds: ids.mentionProfileIds } : {}),
    ...(ids.organizationMentionIds.length ? { organizationMentionIds: ids.organizationMentionIds } : {}),
  }
}
