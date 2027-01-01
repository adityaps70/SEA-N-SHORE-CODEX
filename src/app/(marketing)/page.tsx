import type { Metadata } from 'next'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { BRAND_ASSETS, BRAND_ICONS } from '@/components/brand/brand-assets'
import { faqJsonLd, jsonLdScript, landingFaqs } from '@/components/marketing/faq/faq-data'
import { LandingPage } from '@/components/marketing/landing/landing-page'
import { configuredSocialLinks } from '@/components/navigation/social-links'
import { BUSINESS } from '@/config/business'
import { getVerifiedUser } from '@/features/auth/queries'
import { summarizePlanPrices } from '@/features/billing/components/plan-cards'
import { loadPublicPlanPrices } from '@/features/billing/public-prices'
import { HELP_VIDEO_SLOTS, configuredHelpVideos, withHelpVideoLinksOn } from '@/features/help/how-to-videos'
import { getCognitoEnvironment } from '@/lib/env'
import { DISPLAY_MODE_COOKIE, isStandaloneCookie } from '@/lib/pwa/display-mode'

/** SEO round 1 (3), owner's choice C: the brand plus "sea and shore" and maritime jobs in the title (under 60 characters). */
const TITLE = 'Sea N Shore | Sea and Shore Maritime Jobs & Network'
const DESCRIPTION =
  'Sea N Shore (Sea and Shore) is the maritime network for seafarers and shore staff: sea and shore jobs, courses, events and verified maritime companies.'

export const metadata: Metadata = {
  title: { absolute: TITLE },
  description: DESCRIPTION,
  alternates: { canonical: '/' },
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    url: '/',
    siteName: 'Sea N Shore',
    type: 'website',
    images: [{ url: BRAND_ICONS.ogImage, width: 1200, height: 630, alt: 'Sea N Shore' }],
  },
}

// Rendered per request (Round 14, 3.8 kept this dynamic on purpose): the header, hero and final
// call to action follow the visitor's session, the Google button follows the runtime
// AWS_COGNITO_GOOGLE_ENABLED setting, and the per-request Report-Only CSP nonce (src/proxy.ts) is
// only stamped on dynamically rendered pages. Plan prices come from a shared five-minute cache
// (features/billing/plan-price-cache.ts), not the database on every request.
export const dynamic = 'force-dynamic'

async function resolveViewer() {
  // Fail open: when auth/profile resolution is unavailable the page still renders for
  // an anonymous visitor (see scripts/aws/marketing-home-resilience.test.mjs).
  let viewer: Awaited<ReturnType<typeof getVerifiedUser>> | null = null
  try {
    viewer = await getVerifiedUser()
  } catch {
    viewer = null
  }
  return viewer
}

/** Same rule as /auth/sign-in: Google is offered only when Cognito has it switched on. */
function isGoogleSignInEnabled() {
  try {
    return getCognitoEnvironment().AWS_COGNITO_GOOGLE_ENABLED
  } catch {
    return false
  }
}

function organizationJsonLd() {
  const site = process.env.NEXT_PUBLIC_SITE_URL?.trim().replace(/\/+$/, '')
  const linkedin = configuredSocialLinks().find((link) => link.key === 'linkedin')?.href
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: BUSINESS.brandName,
    legalName: BUSINESS.legalName,
    email: BUSINESS.email,
    telephone: BUSINESS.phone.tel,
    ...(site ? { url: site, logo: `${site}${BRAND_ASSETS.stacked.src}` } : {}),
    // Owner (9 Dec): LinkedIn is the parent company's page, so it describes the parent, not Sea N Shore itself. The
    // footer and phone menu still list it with the other social links.
    sameAs: configuredSocialLinks()
      .filter((link) => link.key !== 'linkedin')
      .map((link) => link.href),
    parentOrganization: {
      '@type': 'Organization',
      name: BUSINESS.legalName,
      ...(linkedin ? { sameAs: linkedin } : {}),
    },
  }
}

export default async function Home() {
  const [viewer, { prices }] = await Promise.all([resolveViewer(), loadPublicPlanPrices()])
  const signedIn = Boolean(viewer)
  // Round I (I3): the Home Screen app starts at "/". A member who is still signed in opens on their feed.
  if (signedIn && isStandaloneCookie((await cookies()).get(DISPLAY_MODE_COOKIE)?.value)) redirect('/home')
  const googleEnabled = isGoogleSignInEnabled()
  // As on /help: "Watch" links only for videos that are set up, and nothing about videos when none is.
  const videos = configuredHelpVideos(HELP_VIDEO_SLOTS)
  const faqs = withHelpVideoLinksOn(landingFaqs({ googleEnabled }), videos)

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(organizationJsonLd()) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(faqJsonLd(faqs)) }} />
      <LandingPage
        signedIn={signedIn}
        googleEnabled={googleEnabled}
        faqs={faqs}
        hasHowToVideos={videos.length > 0}
        prices={{
          creator: summarizePlanPrices(prices, 'creator_pro'),
          organization: summarizePlanPrices(prices, 'organization_pro'),
        }}
      />
    </>
  )
}
