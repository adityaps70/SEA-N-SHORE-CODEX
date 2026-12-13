import type { Metadata } from 'next'
import { LegalList, LegalPage, LegalSection, RelatedPolicies, TextLink } from '@/components/legal/legal-page'
import { BUSINESS, businessAddressLine, complaintHandlingText, grievanceContact } from '@/config/business'
import { metaDescription } from '@/lib/seo/meta'

// Round H (H5): a canonical address and a plain-text search description.
export const metadata: Metadata = {
  title: 'Privacy',
  description: metaDescription(`How ${BUSINESS.brandName} uses account and profile information on the website and in our apps, how payments are processed, and how to make a privacy request.`),
  alternates: { canonical: '/privacy' },
}

export default function PrivacyPage() {
  const grievance = grievanceContact()

  return (
    <LegalPage
      eyebrow="Privacy"
      title="Privacy on Sea N Shore"
      updated="13 December 2026"
      sections={[
        { href: '#how-we-use', label: 'How we use it' },
        { href: '#mobile-apps', label: 'Our apps' },
        { href: '#payments', label: 'Payments' },
        { href: '#age', label: '18+ only' },
        { href: '#your-rights', label: 'Your requests' },
      ]}
      intro={
        <p>
          {BUSINESS.brandName} is operated by <strong className="text-navy-950">{BUSINESS.legalName}</strong>, {businessAddressLine()}, which is responsible for the personal information described here.
        </p>
      }
    >
      <LegalSection id="how-we-use" title="How we use your information">
        <p>Sea N Shore uses account and professional-profile information to provide member identity, discovery, jobs, learning, messaging and community features. Visibility controls should be respected wherever the product offers them.</p>
        <p>Private media and account-only data are not intended to be exposed through public storage addresses. Access should be delivered through authenticated or first-party application flows.</p>
        <p>Members should only publish information they are comfortable sharing with the audience selected for that feature and should keep sensitive personal or credential information out of public posts.</p>
        <p>
          <strong className="text-navy-950">Safety and reports.</strong> Our automated safety filters check posts, comments, profiles and messages for threats, scams and abuse. When you report something, including a private message, our moderation team sees the reported content and your reason, and a message the filters flag is shown to them too. Only Sea N Shore administrators see reported private messages. We keep reports and what we did about them to keep the platform safe.
        </p>
        <p>
          To stop automated sign-ups, our sign-up form uses Cloudflare Turnstile, which checks your browser in the background. Cloudflare&apos;s handling of that information is described in the{' '}
          <TextLink href="https://www.cloudflare.com/turnstile-privacy-policy/">Cloudflare Turnstile Privacy Addendum</TextLink>.
        </p>
        <p>
          We count anonymous page visits on our own servers to see which pages people find useful. This uses no cookies and no outside analytics service, and we do not store IP addresses.
        </p>
      </LegalSection>

      <LegalSection id="mobile-apps" title="Our iPhone and Android apps">
        <p>The {BUSINESS.brandName} apps use the same account and the same information as the website. In addition:</p>
        <LegalList>
          <li><strong className="text-navy-950">Notifications.</strong> If you allow notifications, the app gives us a notification token for your device. We send notifications through Expo&apos;s push service to Apple (iPhone) or Google (Android), who deliver them. You can turn notifications off in the app&apos;s settings or your phone&apos;s settings; signing out stops them.</li>
          <li><strong className="text-navy-950">Camera and photos.</strong> The app uses the camera or your photos only when you choose to take or pick a photo or document, for example a profile photo or a certificate. Images are made smaller on your phone before they are uploaded. The app does not look through your photo library.</li>
          <li><strong className="text-navy-950">Face ID and fingerprint.</strong> If you turn on the app lock, your phone checks your face or fingerprint. We never receive biometric data.</li>
          <li><strong className="text-navy-950">Information kept on your phone.</strong> So that it works with weak or no internet, the app keeps a copy of some information on your phone, such as your profile, recent messages, saved jobs and course lessons you download. It is protected by your phone&apos;s own storage encryption and is removed when you sign out or delete the app.</li>
          <li><strong className="text-navy-950">Crash reports.</strong> When the app crashes, it sends technical details (device model, operating-system and app version, and the error) to Sentry, the service we use to find and fix faults. Crash reports do not include your messages or posts.</li>
          <li><strong className="text-navy-950">Signing in with Apple or Google.</strong> We receive your name and email address as Apple or Google share them with us. With Sign in with Apple you can choose to hide your email address.</li>
          <li>The apps do not read your contacts or your location, do not use advertising identifiers, and do not track you across other companies&apos; apps or websites. We do not sell your information.</li>
        </LegalList>
      </LegalSection>

      <LegalSection id="payments" title="Payments">
        <p>
          Payments are processed by our payment gateway, Cashfree Payments. The card, UPI or bank details you enter at checkout go to Cashfree; {BUSINESS.brandName} keeps the order ID, amount, status and date so we can show receipts, give access and handle refunds.
        </p>
      </LegalSection>

      <LegalSection id="age" title="Only for people aged 18 and over">
        <p>{BUSINESS.brandName} is only for people aged 18 and over. We do not knowingly collect information about anyone under 18. If we learn that an account belongs to someone under 18, we close it and delete its information.</p>
      </LegalSection>

      <LegalSection id="your-rights" title="Your data requests and grievances">
        <LegalList>
          <li>
            Signed-in members can download a copy of their data or permanently delete their account in <TextLink href="/settings#your-data">Settings → Your data &amp; privacy</TextLink>, or in the app under Settings.
          </li>
          <li>
            When you delete your account, your profile, posts, comments, applications, connections and sent messages are deleted. We keep only the records the law requires us to keep, such as tax invoices and payment records, for as long as the law requires.
          </li>
          <li>
            For any other request about your personal data, or a complaint, write to{' '}
            {grievance.name ? <>{grievance.name}, Grievance Officer, at </> : null}
            <TextLink href={`mailto:${grievance.email}`}>{grievance.email}</TextLink>
            {grievance.phone ? <> or call {grievance.phone}</> : null} with the subject &quot;Grievance&quot;. {complaintHandlingText()}
          </li>
        </LegalList>
      </LegalSection>

      <RelatedPolicies
        links={[
          { href: '/contact', label: 'Contact us' },
          { href: '/terms', label: 'Terms' },
          { href: '/refunds', label: 'Refunds & cancellation' },
          { href: '/shipping', label: 'Shipping & delivery' },
        ]}
      />
    </LegalPage>
  )
}
