import { readFileSync } from 'node:fs'
import { siteOrigin } from '@/features/learning/course-seo'

/**
 * SEO round 1 (10): how the worker reaches Google. Nothing here is needed for the site to run: until Google is
 * connected, the dashboard shows sample data and the worker skips the Google refresh.
 *
 * - GOOGLE_SEO_SERVICE_ACCOUNT_JSON (secret, from SSM): the service account's JSON key. It must be added as a user of
 *   the Search Console property (Full, for URL Inspection). Optional: when Search Console will not accept the service
 *   account, an administrator connects their own Google account instead (google-connection.ts).
 * - GOOGLE_SEARCH_CONSOLE_PROPERTY (optional): the property, e.g. "sc-domain:example.com" or "https://example.com/".
 *   Defaults to the domain property of the site address.
 * - GOOGLE_SEARCH_CONSOLE_PREVIOUS_PROPERTIES (optional): comma-separated properties of addresses the site moved away
 *   from, whose search numbers are added to the main property's. Defaults to the domain move's alias hosts (below);
 *   "none" turns this off.
 * - GOOGLE_PAGESPEED_API_KEY (secret, optional): raises the PageSpeed Insights quota; it works without one.
 * The owner-set secrets come from SSM parameters that Terraform creates holding SSM_PLACEHOLDER
 * (infra/aws/app/seo-google-secrets.tf); until the owner replaces it in the AWS console, a value is treated as unset.
 * GOOGLE_SEO_TOKEN_KEY (google-connection.ts) is made inside AWS by scripts/aws/seo-google-secrets-infra.sh.
 */

/** The value Terraform writes into the SEO Google SSM parameters; the owner replaces it in the AWS console. */
export const SSM_PLACEHOLDER = 'set-in-aws-console'

/** A set value (not blank, not the SSM placeholder), trimmed; else null. */
export function configuredValue(value: string | null | undefined) {
  const trimmed = value?.trim()
  return trimmed && trimmed !== SSM_PLACEHOLDER ? trimmed : null
}

export type GoogleServiceAccount = { clientEmail: string; privateKey: string; tokenUri: string }

export type GoogleSeoConfig = {
  /** Null when no service account key is set (the connected Google account, if any, is used instead). */
  account: GoogleServiceAccount | null
  property: string
  /** Properties of the site's earlier addresses; their search numbers are added to the main property's. */
  previousProperties?: string[]
  pageSpeedKey: string | null
}

/**
 * Domain move (12 Dec): the site moved address with Search Console's Change of Address. Google keeps each domain's
 * numbers on its own property, and the history is on the old one, so while the move lasts the dashboard adds the old
 * domain's numbers to the new one's. The old domains are the move's alias hosts (scripts/aws/site-alias-hosts.txt,
 * inlined into the web build as SITE_ALIAS_HOSTS; the worker image holds the file). Emptying that list at the end of
 * the move ends this too; numbers already saved stay.
 */
export const SITE_ALIAS_HOSTS_FILE = 'scripts/aws/site-alias-hosts.txt'
const HOSTNAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/

function aliasHosts(env: Record<string, string | undefined>) {
  let raw = env.SITE_ALIAS_HOSTS ?? process.env.SITE_ALIAS_HOSTS
  if (raw === undefined) {
    try {
      raw = readFileSync(SITE_ALIAS_HOSTS_FILE, 'utf8')
    } catch {
      raw = ''
    }
  }
  return raw.split(/[\s,]+/).map((host) => host.trim().toLowerCase()).filter((host) => HOSTNAME.test(host))
}

/** Marks a refresh error from an earlier address's property: its numbers were left out, the main ones were saved. */
export const PREVIOUS_PROPERTY_SUFFIX = '@previous'

/** Marks a search refresh where some queries failed ("…@partial:appearance,country"); the rest were saved. */
export const PARTIAL_SEARCH_MARK = '@partial:'

/** A refresh error that still saved numbers (some queries or the old address failed): it counts as a refresh. */
export function partlyWorked(error: string | null | undefined) {
  return Boolean(error && (error.includes(PREVIOUS_PROPERTY_SUFFIX) || error.includes(PARTIAL_SEARCH_MARK)))
}

/** The host a property covers ("sc-domain:example.com" or "https://www.example.com/" → "example.com"), else null. */
export function propertyHost(property: string) {
  if (property.startsWith('sc-domain:')) return property.slice('sc-domain:'.length).trim().toLowerCase() || null
  try {
    return new URL(property).hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return null
  }
}

function previousProperties(env: Record<string, string | undefined>, property: string) {
  const text = env.GOOGLE_SEARCH_CONSOLE_PREVIOUS_PROPERTIES?.trim()
  const listed = !text ? aliasHosts(env).map((host) => `sc-domain:${host}`) : text.toLowerCase() === 'none' ? [] : text.split(',')
  const main = propertyHost(property)
  const seen = new Set<string>()
  return listed
    .map((entry) => entry.trim())
    .filter((entry) => {
      const host = entry ? propertyHost(entry) : null
      if (!host || host === main || seen.has(host)) return false
      seen.add(host)
      return true
    })
}

export function parseServiceAccount(raw: string | undefined | null): GoogleServiceAccount | null {
  const text = configuredValue(raw)
  if (!text) return null
  try {
    const value = JSON.parse(text) as { client_email?: unknown; private_key?: unknown; token_uri?: unknown; type?: unknown }
    if (value.type !== 'service_account' || typeof value.client_email !== 'string' || typeof value.private_key !== 'string') return null
    if (!value.private_key.includes('PRIVATE KEY')) return null
    const tokenUri = typeof value.token_uri === 'string' && value.token_uri.startsWith('https://') ? value.token_uri : 'https://oauth2.googleapis.com/token'
    return { clientEmail: value.client_email, privateKey: value.private_key, tokenUri }
  } catch {
    return null
  }
}

export function defaultSearchConsoleProperty(origin = siteOrigin()) {
  try {
    return `sc-domain:${new URL(origin).hostname.replace(/^www\./, '')}`
  } catch {
    return null
  }
}

export function googleSeoConfig(env: Record<string, string | undefined> = process.env): GoogleSeoConfig | null {
  const property = env.GOOGLE_SEARCH_CONSOLE_PROPERTY?.trim() || defaultSearchConsoleProperty()
  if (!property) return null
  return {
    account: parseServiceAccount(env.GOOGLE_SEO_SERVICE_ACCOUNT_JSON),
    property,
    previousProperties: previousProperties(env, property),
    pageSpeedKey: configuredValue(env.GOOGLE_PAGESPEED_API_KEY),
  }
}
