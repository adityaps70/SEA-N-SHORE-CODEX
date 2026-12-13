import type { Metadata } from 'next'
import Link from '@/components/navigation/intent-link'
import { LegalList, LegalPage, LegalSection, RelatedPolicies, TextLink } from '@/components/legal/legal-page'
import { BUSINESS, businessAddressLine, complaintHandlingText } from '@/config/business'
import { metaDescription } from '@/lib/seo/meta'
import { TRIAL_CANCEL_NOTICE_TEXT, trialReminderDaysText } from '@/features/billing/trial-copy'
import { loadPlanTrialSettings } from '@/features/billing/trial-offer'

// Round H (H5): a canonical address and a plain-text search description.
export const metadata: Metadata = {
  title: 'Terms',
  description: metaDescription(`The terms for using ${BUSINESS.brandName}: who can join (18+), zero tolerance for abuse, reporting and blocking, your content, copyright, payments and plans, and our apps.`),
  alternates: { canonical: '/terms' },
}

// Auto-pay free trials (PR 4): the free-trial item depends on the plan_trials_2027 site setting (trials outside India),
// read on every request so an admin's change shows at once. A failed read is the default (switch off).
export const dynamic = 'force-dynamic'

export default async function TermsPage() {
  const trialSettings = await loadPlanTrialSettings()
  return (
    <LegalPage
      eyebrow="Terms"
      title="Responsible use of Sea N Shore"
      updated="13 December 2026"
      sections={[
        { href: '#eligibility', label: 'Who can join' },
        { href: '#responsible-use', label: 'Lawful use' },
        { href: '#community-standards', label: 'Zero tolerance' },
        { href: '#reporting', label: 'Report & block' },
        { href: '#user-content', label: 'Your content' },
        { href: '#platform-ip', label: 'Our materials' },
        { href: '#copyright-complaints', label: 'Copyright' },
        { href: '#payments', label: 'Payments & plans' },
        { href: '#mobile-apps', label: 'Our apps' },
        { href: '#contact', label: 'Contact' },
      ]}
      intro={
        <p>
          {BUSINESS.brandName} ({BUSINESS.brandTagline}) is operated by <strong className="text-navy-950">{BUSINESS.legalName}</strong>, {businessAddressLine()}. In these terms, &quot;{BUSINESS.brandName}&quot;, &quot;we&quot; and &quot;us&quot; mean {BUSINESS.legalName}.
        </p>
      }
    >
      <LegalSection id="eligibility" title="Who can use Sea N Shore">
        <LegalList>
          <li>You must be <strong className="text-navy-950">at least 18 years old</strong> to create a {BUSINESS.brandName} account or use the platform. By creating an account, you confirm that you are 18 or older.</li>
          <li>If we learn that an account belongs to someone under 18, we close it and delete its information.</li>
          <li>Each account is for one person. Organisations are managed by people, each signed in with their own account.</li>
        </LegalList>
      </LegalSection>

      <section aria-labelledby="responsible-use">
        <h2 id="responsible-use" className="text-lg font-bold text-navy-950">Professional and lawful use</h2>
        <div className="mt-2 space-y-3">
          <p>Members are responsible for the accuracy of information they submit and for using jobs, learning, messaging and community features professionally and lawfully.</p>
          <p>Do not impersonate another person or organisation, post fraudulent vacancies, misuse another member&apos;s information, or use the platform to distribute harmful, deceptive, infringing or unlawful content.</p>
          <p>Professional verification and trust signals improve context but do not replace a member&apos;s own due diligence before entering employment, commercial or training arrangements.</p>
        </div>
      </section>

      <LegalSection id="community-standards" title="Zero tolerance for objectionable content and abusive users">
        <p>{BUSINESS.brandName} has <strong className="text-navy-950">zero tolerance</strong> for objectionable content and abusive behaviour. You must not post, upload or send any of the following, anywhere on the platform, including posts, comments, messages, profiles, jobs, events, courses and communities:</p>
        <LegalList>
          <li>threats, harassment, bullying, stalking or intimidation;</li>
          <li>hate speech, or content that attacks people because of their nationality, race, caste, religion, gender, sexual orientation, disability or similar characteristics;</li>
          <li>sexual or pornographic content, and any content that sexualises children;</li>
          <li>graphic violence, or content that encourages self-harm, terrorism or other illegal acts;</li>
          <li>scams and fraud, including recruitment-fee scams, fake vacancies, fake or altered certificates, and requests for passwords, one-time codes (OTPs) or bank details;</li>
          <li>spam, or another person&apos;s personal information shared without their permission.</li>
        </LegalList>
        <p>Automated safety filters can stop some content from being posted or sent, and our team reviews what members report. We may remove content, limit features, or suspend or permanently close an account that breaks these rules, without notice where safety requires it. We may report serious matters to the authorities.</p>
      </LegalSection>

      <LegalSection id="reporting" title="Reporting, blocking and how fast we act">
        <LegalList>
          <li>Posts, comments, profiles, jobs, events and communities have a <strong className="text-navy-950">Report</strong> option, and a conversation can be reported from its menu.</li>
          <li>You can <strong className="text-navy-950">block</strong> a member from their profile, from a conversation or from a post&apos;s menu. Blocked members can&apos;t message you, and you no longer see each other&apos;s profiles, posts or activity. Manage the list in Settings → Blocked &amp; muted.</li>
          <li><strong className="text-navy-950">{complaintHandlingText()}</strong> Action can include removing the content and suspending or closing the account responsible.</li>
          <li>For any other complaint, write to <TextLink href={`mailto:${BUSINESS.email}`}>{BUSINESS.email}</TextLink> with the subject &quot;Grievance&quot;.</li>
        </LegalList>
      </LegalSection>

      <section aria-labelledby="user-content">
        <h2 id="user-content" className="text-lg font-bold text-navy-950">User content and intellectual property</h2>
        <div className="mt-2 space-y-3">
          <p><strong className="text-navy-950">You retain ownership</strong> of the original content and intellectual-property rights you hold in material you post, upload or otherwise provide to Sea N Shore.</p>
          <p>When you submit user-generated content, you grant Sea N Shore a non-exclusive, worldwide, royalty-free licence to host, store, reproduce, process, technically format, display and distribute that content as reasonably necessary to operate, secure and provide the platform, including making it available to the audience you choose. This licence does not transfer ownership of your content to Sea N Shore.</p>
          <p>The licence continues for as long as the content remains on the service and may continue only to the extent reasonably necessary for backups, legal compliance, dispute handling, safety records or content that other members have independently shared or incorporated into permitted platform activity.</p>
          <p>You must have the rights and permissions needed for anything you upload. Do not post copyrighted images, videos, documents, articles, logos, course materials or other protected works unless you own them, have permission, or another lawful basis allows the use.</p>
        </div>
      </section>

      <section aria-labelledby="platform-ip">
        <h2 id="platform-ip" className="text-lg font-bold text-navy-950">Sea N Shore materials</h2>
        <p className="mt-2">The Sea N Shore name, branding, interface, software, original platform content and other materials supplied by Sea N Shore or its licensors remain protected by applicable intellectual-property laws. These terms do not grant members ownership of those materials.</p>
      </section>

      <section aria-labelledby="copyright-complaints">
        <h2 id="copyright-complaints" className="text-lg font-bold text-navy-950">Copyright complaints and review</h2>
        <div className="mt-2 space-y-3">
          <p>If you believe content on Sea N Shore infringes your copyright or other intellectual-property rights, use the content&apos;s <strong className="text-navy-950">Report</strong> control and choose <strong className="text-navy-950">Copyright or intellectual property infringement</strong>. Provide enough information to identify the original work, the material complained of, and your ownership or authority to act.</p>
          <p>Copyright complaints enter the platform moderation queue for review. Sea N Shore may request additional information, restrict or remove content while a complaint is assessed, preserve relevant records, restore content where appropriate, and take action against repeated or abusive misuse of the platform.</p>
          <p>
            See the <Link href="/copyright" prefetch={false} className="font-semibold text-ocean-700 hover:underline">Copyright &amp; IP Policy</Link> for the reporting workflow and information to include in a complaint.
          </p>
        </div>
      </section>

      <LegalSection id="payments" title="Payments, plans and paid content">
        <LegalList>
          <li>Payments on {BUSINESS.brandName} are processed by our payment gateway, Cashfree Payments.</li>
          <li>Prices are in Indian rupees (INR) and include applicable taxes where this is stated at checkout. You see the exact amount before you pay.</li>
          <li>
            Creator Pro and Organization Pro renew automatically at the end of each monthly or yearly period, at the price shown when you subscribed, until you cancel auto-renew in Settings → Membership &amp; billing (or the organization&apos;s Plan &amp; billing). After you cancel, access continues until the end of the period already paid for.
          </li>
          <li data-testid="terms-free-trials">
            <strong className="text-navy-950">Free trials.</strong> Each member and each organization can have one free trial of Creator Pro or Organization Pro, once. From 1 January 2027 a free trial lasts one month and starts only after you set up an auto-pay mandate at checkout, with UPI AutoPay, a card or a bank account. Setting it up may include a refundable ₹1 check. Before you approve, we show the date the trial ends and the price you will pay after it. If you do not cancel, the first payment is taken automatically on that date. We email you {trialReminderDaysText()} before. The plan then renews as described above. To cancel, turn off auto-renew in Settings → Membership &amp; billing (or the organization&apos;s Plan &amp; billing) {TRIAL_CANCEL_NOTICE_TEXT} the trial end date. You are not charged, and Pro stays on until that date. Cancelling the mandate in your UPI app or with your bank also stops the payment if done {TRIAL_CANCEL_NOTICE_TEXT}. Trials started before 1 January 2027 keep the terms they were started on. If auto-pay is not approved, no trial starts and you can try again.
            {trialSettings.trialsOutsideIndia ? null : ' Free trials are open to members who live in India or hold Indian nationality, and to organizations based in India.'}
          </li>
          <li>
            For paid events and courses, {BUSINESS.brandName} acts as a marketplace: we collect the payment on behalf of the event organiser or trainer and pay them their share, minus a platform fee.
          </li>
          <li>
            Refunds and cancellations follow the <TextLink href="/refunds">Refund &amp; cancellation policy</TextLink>. How and when you get access after paying is explained in the <TextLink href="/shipping">Shipping &amp; delivery policy</TextLink>.
          </li>
        </LegalList>
      </LegalSection>

      <LegalSection id="mobile-apps" title="Our iPhone and Android apps">
        <LegalList>
          <li>These terms also apply when you use the {BUSINESS.brandName} apps for iPhone and Android. The apps use the same account, and the same rules apply.</li>
          <li>If you download an app from Apple&apos;s App Store, Apple&apos;s Standard Licensed Application End User License Agreement also applies to your use of the app.</li>
          <li>Apple and Google are not parties to these terms and are not responsible for the apps, their content or their support. For help, contact us.</li>
          <li>You can delete your account in the app (Settings → Delete account) or on the website, in Settings → Your data &amp; privacy.</li>
        </LegalList>
      </LegalSection>

      <LegalSection id="contact" title="Contact">
        <p>
          Questions about these terms? <TextLink href="/contact">Contact us</TextLink> at <TextLink href={`mailto:${BUSINESS.email}`}>{BUSINESS.email}</TextLink>.
        </p>
      </LegalSection>

      <RelatedPolicies
        links={[
          { href: '/privacy', label: 'Privacy Policy' },
          { href: '/refunds', label: 'Refunds & cancellation' },
          { href: '/shipping', label: 'Shipping & delivery' },
          { href: '/pricing', label: 'Pricing' },
          { href: '/contact', label: 'Contact us' },
        ]}
      />
    </LegalPage>
  )
}
