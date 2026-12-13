import { BUSINESS } from '@/config/business'
import { MOBILE_API_VERSION } from './http'

/**
 * Mobile app (API v1): GET /api/mobile/v1/config, read by the app at start-up before sign-in.
 *
 * - `minimumAppVersion`: an app older than this shows a native "Please update" screen instead of failing on an API it
 *   no longer understands. Raise it only when an older app would break.
 * - `links`: the legal and help pages the app opens in the in-app browser (the only web pages it shows).
 * - `support`: the published contact details (Apple guideline 1.2), from the one business-details source.
 *
 * No secrets and nothing member-specific: this answer is public.
 */
export const MINIMUM_APP_VERSION = { ios: '1.0.0', android: '1.0.0' } as const

const LEGAL_PATHS = {
  terms: '/terms',
  privacy: '/privacy',
  refunds: '/refunds',
  copyright: '/copyright',
  help: '/help',
  contact: '/contact',
} as const

export function mobileConfig(siteOrigin: string) {
  const links = Object.fromEntries(
    Object.entries(LEGAL_PATHS).map(([key, path]) => [key, new URL(path, siteOrigin).toString()]),
  ) as Record<keyof typeof LEGAL_PATHS, string>

  return {
    apiVersion: MOBILE_API_VERSION,
    minimumAppVersion: MINIMUM_APP_VERSION,
    links,
    support: {
      email: BUSINESS.email,
      phone: BUSINESS.phone.tel,
      phoneDisplay: BUSINESS.phone.display,
      hours: BUSINESS.supportHours,
      responseTime: BUSINESS.responseTime,
    },
    operator: BUSINESS.legalName,
  }
}
