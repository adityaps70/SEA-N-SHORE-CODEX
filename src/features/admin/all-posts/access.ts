import type { QueryResultRow } from 'pg'
import {
  allows,
  type CountryAdminLevel,
  type CountryAdminPermissions,
  type CountryAdminSection,
} from '@/features/country-admins/sections'
import {
  isPlatformAdministratorRow,
  loadCountryAdminAccess,
  SectionForbiddenError,
  type SectionScope,
} from '@/features/country-admins/scope'

/**
 * Admin › All posts: who may view the feed of every post, who may remove a post from it, and which countries each
 * may see. This file is the one place that decides it; the page, the list query and the remove action all ask here.
 *
 * This release: platform administrators only (they see every country and may remove).
 *
 * Country admins come in one small follow-up, by setting ALL_POSTS_COUNTRY_SECTION:
 * - 'moderation' (no migration): a country admin with Moderation "view" sees their countries' posts, and with "act"
 *   may remove them;
 * - 'all_posts' (needs a migration that widens country_admin_permissions_section_check, plus the section in
 *   country-admins/sections.ts): the same, through a section of its own.
 * A country admin's posts are those whose country (country-admins/item-country-sql.ts › postCountrySql: the
 * organization a post is published as, or else its author's residence) is one of theirs, the same rule Moderation
 * uses for reported posts. A post with no known country is platform only.
 */

/** The country-admin section that opens All posts to country admins; null keeps it for platform administrators. */
export const ALL_POSTS_COUNTRY_SECTION: CountryAdminSection | null = null

/** The admin asking, as the admin console or the database knows them. */
export type AllPostsAdmin =
  | { kind: 'platform' }
  | { kind: 'country'; countries: readonly string[]; permissions: CountryAdminPermissions }
  | { kind: 'none' }

export type AllPostsAccess = {
  canView: true
  /** May remove a post (with a reason, through the Moderation remove path). */
  canAct: boolean
  /** The countries whose posts they see; null means every post, whatever its country. */
  countries: string[] | null
}

/** The decision: null means no access at all. */
export function decideAllPostsAccess(
  admin: AllPostsAdmin,
  countrySection: CountryAdminSection | null = ALL_POSTS_COUNTRY_SECTION,
): AllPostsAccess | null {
  if (admin.kind === 'platform') return { canView: true, canAct: true, countries: null }
  if (admin.kind !== 'country' || !countrySection || !admin.countries.length) return null
  if (!allows(admin.permissions, countrySection, 'view')) return null
  return { canView: true, canAct: allows(admin.permissions, countrySection, 'act'), countries: [...admin.countries] }
}

type Query = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>

/**
 * The same decision, made in SQL for the list query and the remove action (never trusting the page). Returns the
 * scope the country checks use, or throws SectionForbiddenError ('admin_forbidden'). `lock` takes the platform role
 * row (and a country admin's row) for update, so a removal and a role change never cross.
 */
export async function resolveAllPostsScope(
  query: Query,
  userId: string,
  level: CountryAdminLevel,
  options: { lock?: boolean; countrySection?: CountryAdminSection | null } = {},
): Promise<SectionScope> {
  const countrySection = options.countrySection === undefined ? ALL_POSTS_COUNTRY_SECTION : options.countrySection
  let admin: AllPostsAdmin = { kind: 'none' }
  if (await isPlatformAdministratorRow(query, userId, { lock: options.lock })) {
    admin = { kind: 'platform' }
  } else if (countrySection) {
    if (options.lock) {
      const [table] = await query(`select to_regclass('public.country_admins') is not null as ready`)
      if (table?.ready === true) await query(`select 1 from public.country_admins where profile_id = $1 for update`, [userId])
    }
    const countryAdmin = await loadCountryAdminAccess(query, userId)
    if (countryAdmin) admin = { kind: 'country', ...countryAdmin }
  }
  const access = decideAllPostsAccess(admin, countrySection)
  if (!access || (level === 'act' && !access.canAct)) throw new SectionForbiddenError()
  return access.countries ? { kind: 'country', countries: access.countries, level: access.canAct ? 'act' : 'view' } : { kind: 'platform' }
}
