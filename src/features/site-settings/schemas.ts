import { z } from 'zod'
import { DEFAULT_BLOCKED_EMAIL_DOMAINS, DEFAULT_RESERVED_WORDS, nameWords, normaliseEmailDomain } from '@/features/auth/signup-rules'

/**
 * Round H (H7): admin-edited site settings (Admin › Site settings), stored one row per key in
 * public.site_settings (migration 0089). Each key has its own schema and default here, so every read is
 * validated and a missing or unreadable row falls back to the default (an empty section, never invented
 * content). Pure, safe to import from client and server code.
 */

export const SITE_SETTING_KEYS = ['grievance_officer', 'about_page', 'social_handles', 'signup_protection', 'partial_discount_coupons', 'plan_trials_2027', 'opportunities', 'platform_courses_company', 'founding_member_plan'] as const
export type SiteSettingKey = (typeof SITE_SETTING_KEYS)[number]

const optionalText = (max: number, message: string) => z.string().trim().max(max, { error: message })

const optionalEmail = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, { error: 'That email address is too long.' })
  .refine((value) => value === '' || z.email().safeParse(value).success, { error: 'Enter a valid email address, like name@example.com.' })

/** The Grievance Officer on the Contact page. Empty until the owner appoints one. */
export const grievanceOfficerSchema = z
  .object({
    name: optionalText(120, 'Keep the name under 120 characters.'),
    email: optionalEmail,
    responseTime: optionalText(120, 'Keep the response time under 120 characters.'),
  })
  .superRefine((value, context) => {
    if (value.name && !value.email) context.addIssue({ code: 'custom', path: ['email'], message: 'Add the Grievance Officer’s email address, or clear the name.' })
    if (value.email && !value.name) context.addIssue({ code: 'custom', path: ['name'], message: 'Add the Grievance Officer’s name, or clear the email address.' })
    if (value.responseTime && !value.name) context.addIssue({ code: 'custom', path: ['responseTime'], message: 'Add the Grievance Officer’s name and email before the response time.' })
  })

export type GrievanceOfficer = z.infer<typeof grievanceOfficerSchema>

/** True when the Contact page can name the officer. */
export function hasGrievanceOfficer(value: GrievanceOfficer) {
  return Boolean(value.name && value.email)
}

/** Image types an admin may upload for the About page, and the largest size. */
export const SITE_IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' } as const
export const SITE_IMAGE_MAX_BYTES = 2 * 1024 * 1024

/** Uploaded About page images: `site/about/<uuid>.<ext>` in the media bucket (see admin-actions.ts). */
export const SITE_IMAGE_PATH = /^site\/about\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:png|jpg|webp)$/

const imagePath = z
  .string()
  .trim()
  .refine((value) => value === '' || SITE_IMAGE_PATH.test(value), { error: 'Upload the image again.' })
  .transform((value) => value || null)
  .nullable()

/** A link from the About page: https, or a page on this site (starting with "/"). */
const optionalLink = z
  .string()
  .trim()
  .max(500, { error: 'Keep the link under 500 characters.' })
  .refine((value) => value === '' || /^\/(?!\/)[^\s]*$/.test(value) || /^https:\/\/[^\s/]+\.[^\s]+$/.test(value), {
    error: 'Use a link that starts with https:// or a page on this site that starts with /.',
  })
  .transform((value) => value || null)
  .nullable()

export const aboutPersonSchema = z.object({
  name: z.string().trim().min(1, { error: 'Add the person’s name.' }).max(120, { error: 'Keep the name under 120 characters.' }),
  role: optionalText(120, 'Keep the role under 120 characters.'),
  bio: optionalText(600, 'Keep the short bio under 600 characters.'),
  photoPath: imagePath.default(null),
  profileUrl: optionalLink.default(null),
})

export const aboutPartnerSchema = z.object({
  name: z.string().trim().min(1, { error: 'Add the partner’s name.' }).max(120, { error: 'Keep the name under 120 characters.' }),
  logoPath: imagePath.default(null),
  websiteUrl: optionalLink.default(null),
})

export const memberNumbersSchema = z.object({
  /** The section is shown only when the admin switches it on. */
  enabled: z.boolean().default(false),
  members: z.boolean().default(true),
  organizations: z.boolean().default(true),
  courses: z.boolean().default(true),
})

export const ABOUT_LIMITS = { founders: 6, team: 24, partners: 24 } as const

export const aboutPageSchema = z.object({
  founders: z.array(aboutPersonSchema).max(ABOUT_LIMITS.founders, { error: `Add up to ${ABOUT_LIMITS.founders} founders.` }).default([]),
  team: z.array(aboutPersonSchema).max(ABOUT_LIMITS.team, { error: `Add up to ${ABOUT_LIMITS.team} team members.` }).default([]),
  partners: z.array(aboutPartnerSchema).max(ABOUT_LIMITS.partners, { error: `Add up to ${ABOUT_LIMITS.partners} partners.` }).default([]),
  memberNumbers: memberNumbersSchema.default({ enabled: false, members: true, organizations: true, courses: true }),
})

export type AboutPerson = z.infer<typeof aboutPersonSchema>
export type AboutPartner = z.infer<typeof aboutPartnerSchema>
export type AboutPageContent = z.infer<typeof aboutPageSchema>
export type MemberNumbersChoice = z.infer<typeof memberNumbersSchema>

/**
 * Round I (I1): Sea N Shore's social handles, shown in the footer of job share images. A handle without the "@"
 * and without a web address (e.g. seaandshore.in); empty leaves that network out.
 */
export const SOCIAL_HANDLE_NETWORKS = ['instagram', 'linkedin', 'facebook', 'x', 'youtube'] as const
export type SocialHandleNetwork = (typeof SOCIAL_HANDLE_NETWORKS)[number]
export const SOCIAL_HANDLE_LABELS: Record<SocialHandleNetwork, string> = {
  instagram: 'Instagram',
  linkedin: 'LinkedIn',
  facebook: 'Facebook',
  x: 'X',
  youtube: 'YouTube',
}

const socialHandle = z
  .string()
  .trim()
  .transform((value) => value.replace(/^@/, ''))
  .refine((value) => value === '' || /^[A-Za-z0-9._-]{1,60}$/.test(value), { error: 'Use the handle only: letters, numbers, dots, dashes or underscores, without a web address.' })

export const socialHandlesSchema = z.object({
  instagram: socialHandle.default(''),
  linkedin: socialHandle.default(''),
  facebook: socialHandle.default(''),
  x: socialHandle.default(''),
  youtube: socialHandle.default(''),
})

export type SocialHandles = z.infer<typeof socialHandlesSchema>

/**
 * Sign-up protection (owner, 1 Dec): the alias and throwaway email domains refused at sign-up, the reserved words
 * refused in names and usernames (whole words), the sign-up spike alert threshold and the "possibly linked accounts"
 * window. Apple's privaterelay.appleid.com is never refused (signup-rules.ts), even if listed here.
 */
export const signupProtectionSchema = z.object({
  blockedEmailDomains: z.array(z.string()).max(5000, { error: 'Keep the list under 5,000 domains.' })
    .transform((values, context) => {
      const domains = new Set<string>()
      for (const value of values) {
        if (!value.trim()) continue
        const domain = normaliseEmailDomain(value)
        if (!domain) {
          context.addIssue({ code: 'custom', message: `“${value.trim().slice(0, 60)}” isn’t a domain like mailinator.com.` })
          return z.NEVER
        }
        domains.add(domain)
      }
      return [...domains].sort()
    }),
  reservedWords: z.array(z.string()).max(500, { error: 'Keep the list under 500 words.' })
    .transform((values) => [...new Set(values.map((value) => nameWords(value).join(' ')).filter(Boolean))]),
  spikeThresholdPerHour: z.number().int({ error: 'Enter a whole number of accounts.' }).min(5, { error: 'Use at least 5 accounts an hour.' }).max(100_000, { error: 'Use at most 100,000 accounts an hour.' }),
  linkedWindowHours: z.number().int({ error: 'Enter a whole number of hours.' }).min(1, { error: 'Use at least 1 hour.' }).max(168, { error: 'Use at most 168 hours (a week).' }),
})

export type SignupProtection = z.infer<typeof signupProtectionSchema>

/**
 * Owner (2 Dec): "Partial-discount coupons for members" (Admin › Billing › Coupons), off by default. While off, a
 * 1–99% coupon (Plan coupons Part B, charged by Sea N Shore) works only on an admin-only test price; members are told
 * the code can't be used yet. Free-time coupons (free months, 100% off) are not affected.
 */
export const partialDiscountCouponsSchema = z.object({ enabledForMembers: z.boolean() })
export type PartialDiscountCoupons = z.infer<typeof partialDiscountCouponsSchema>

/**
 * Opportunities, phase 1 (Dec 2026): who can use the section. off: nobody (no menu entry, its pages answer not found,
 * its actions refuse). admins: platform administrators only, for testing. on: every active member.
 */
export const OPPORTUNITIES_MODES = ['off', 'admins', 'on'] as const
export type OpportunitiesMode = (typeof OPPORTUNITIES_MODES)[number]
export const opportunitiesSettingSchema = z.object({ mode: z.enum(OPPORTUNITIES_MODES, { error: 'Choose off, administrators only or on.' }) })
export type OpportunitiesSetting = z.infer<typeof opportunitiesSettingSchema>

/** The shortest and longest test trial (days). A mandate's first charge must be at least ~26 hours after setup. */
export const TEST_TRIAL_DAYS_MIN = 2
export const TEST_TRIAL_DAYS_MAX = 31
const UUID_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const uuidList = z.array(z.string().trim().toLowerCase().regex(UUID_TEXT, { error: 'Use the account’s id, like 3f2a…-…' }))
  .max(50, { error: 'Keep the list under 50 accounts.' })
  .transform((values) => [...new Set(values)])

/**
 * Auto-pay free trials from 1 January 2027 (owner, 10 Dec). The switch date itself is fixed in code
 * (billing/plans.ts MANDATE_TRIALS_FROM); these are the owner's switches around it, all off / empty by default:
 * - earlyAccessProfileIds / earlyAccessCompanyIds: the members and organizations (the owner's test account and test
 *   organization) offered the auto-pay trial before the switch date.
 * - testTrialDays: before the switch date only, an early-access trial lasts this many days instead of one month
 *   (at least 2: a mandate's first charge must be more than a day after it is set up).
 * - refundWindow48h: the 48-hour refund exception, stored only (wording and admin read it later).
 * - trialsOutsideIndia: members and organizations outside India are offered the auto-pay trial too.
 * A failed read is the default, which offers nobody anything early.
 */
export const planTrials2027Schema = z.object({
  earlyAccessProfileIds: uuidList.default([]),
  earlyAccessCompanyIds: uuidList.default([]),
  testTrialDays: z.number()
    .int({ error: 'Enter a whole number of days.' })
    .min(TEST_TRIAL_DAYS_MIN, { error: `Use at least ${TEST_TRIAL_DAYS_MIN} days.` })
    .max(TEST_TRIAL_DAYS_MAX, { error: `Use at most ${TEST_TRIAL_DAYS_MAX} days.` })
    .nullable()
    .default(null),
  refundWindow48h: z.boolean().default(false),
  trialsOutsideIndia: z.boolean().default(false),
})
export type PlanTrials2027 = z.infer<typeof planTrials2027Schema>

/**
 * Private training, our own public courses free for staff (owner, 30 Dec 2026): which organization counts as "our
 * own". Only a platform administrator sets or clears it, from Admin › Organizations (logged with the old and new id,
 * never a name). Empty (the default): nothing is included for any organization. The database reads the same row
 * (course-publication.ts platformCoursesCompanyIdSql).
 */
export const platformCoursesCompanySchema = z.object({
  companyId: z.string().trim().toLowerCase().regex(UUID_TEXT, { error: 'Choose an organization.' }).nullable(),
})
export type PlatformCoursesCompany = z.infer<typeof platformCoursesCompanySchema>

/** The most places an administrator may set for the Founding Member plan. */
export const FOUNDING_MEMBER_SEAT_LIMIT_MAX = 1000

/**
 * The last moment to buy the Founding Member plan (owner, 1 Jan 2027): 31 March 2027, 11:59 PM India time
 * (2027-03-31T23:59:00+05:30). The default the Admin setting starts from; Admin can change it.
 */
export const FOUNDING_MEMBER_DEFAULT_ENDS_AT = '2027-03-31T18:29:00.000Z'

/**
 * Founding Member, Lifetime (owner, Dec 2026): a one-time Creator Pro plan sold on the website only. Off by default.
 * - enabled: the switch. While off, nothing shows on the plans page and no order can be created; existing plans,
 *   trials and prices are not affected either way.
 * - seatLimit: how many places are sold (10; owner, 28 Dec 2026). Paid places plus places held by an open checkout count; a refunded place
 *   goes back.
 * - endsAt: no new order from this moment (a payment started before it is still honoured). It must be set before the
 *   switch can be turned on, so the offer is never open without an end.
 * A failed read, or a stored value that no longer validates, is the default: off.
 */
export const foundingMemberPlanSchema = z.object({
  enabled: z.boolean().default(false),
  seatLimit: z.number()
    .int({ error: 'Enter a whole number of places.' })
    .min(1, { error: 'Use at least 1 place.' })
    .max(FOUNDING_MEMBER_SEAT_LIMIT_MAX, { error: `Use at most ${FOUNDING_MEMBER_SEAT_LIMIT_MAX.toLocaleString('en-IN')} places.` })
    .default(10),
  endsAt: z.iso.datetime({ offset: true, error: 'Enter a valid end date and time.' })
    .transform((value) => new Date(value).toISOString())
    .nullable()
    .default(null),
}).superRefine((value, context) => {
  if (value.enabled && !value.endsAt) context.addIssue({ code: 'custom', path: ['endsAt'], message: 'Set the end date before switching the Founding Member plan on.' })
})
export type FoundingMemberPlanSetting = z.infer<typeof foundingMemberPlanSchema>

export const SITE_SETTING_SCHEMAS = {
  grievance_officer: grievanceOfficerSchema,
  about_page: aboutPageSchema,
  social_handles: socialHandlesSchema,
  signup_protection: signupProtectionSchema,
  partial_discount_coupons: partialDiscountCouponsSchema,
  plan_trials_2027: planTrials2027Schema,
  opportunities: opportunitiesSettingSchema,
  platform_courses_company: platformCoursesCompanySchema,
  founding_member_plan: foundingMemberPlanSchema,
} as const satisfies Record<SiteSettingKey, z.ZodType>

export type SiteSettingValue<K extends SiteSettingKey> = z.infer<(typeof SITE_SETTING_SCHEMAS)[K]>

export const SITE_SETTING_DEFAULTS: { [K in SiteSettingKey]: SiteSettingValue<K> } = {
  grievance_officer: { name: '', email: '', responseTime: '' },
  about_page: { founders: [], team: [], partners: [], memberNumbers: { enabled: false, members: true, organizations: true, courses: true } },
  // The accounts already linked in the site footer (components/navigation/social-links.ts) until an admin edits them.
  social_handles: { instagram: 'seaandshore.in', linkedin: '', facebook: 'seanshore.in', x: 'inseaandshore', youtube: '' },
  signup_protection: {
    blockedEmailDomains: [...DEFAULT_BLOCKED_EMAIL_DOMAINS],
    reservedWords: [...DEFAULT_RESERVED_WORDS],
    spikeThresholdPerHour: 50,
    linkedWindowHours: 6,
  },
  // Off until the owner switches it on after the supervised live test.
  partial_discount_coupons: { enabledForMembers: false },
  // Nobody early, no test length, no refund exception, nobody outside India: the owner turns each on.
  plan_trials_2027: { earlyAccessProfileIds: [], earlyAccessCompanyIds: [], testTrialDays: null, refundWindow48h: false, trialsOutsideIndia: false },
  // Off until the owner switches it on, after the lawyer's review of its words.
  opportunities: { mode: 'off' },
  // Empty until a platform administrator chooses the organization: nothing is included.
  platform_courses_company: { companyId: null },
  // Off, 10 places, last date 31 March 2027 11:59 PM IST (owner, 1 Jan 2027): the owner switches it on in Admin.
  // A saved value keeps its own end date (the schema does not fill one in), so it can never be on without one.
  founding_member_plan: { enabled: false, seatLimit: 10, endsAt: FOUNDING_MEMBER_DEFAULT_ENDS_AT },
}

/** A stored value read through its schema; anything that no longer validates reads as the default. */
export function parseSiteSetting<K extends SiteSettingKey>(key: K, value: unknown): SiteSettingValue<K> {
  const parsed = SITE_SETTING_SCHEMAS[key].safeParse(value)
  return parsed.success ? parsed.data as SiteSettingValue<K> : SITE_SETTING_DEFAULTS[key]
}

export function isSiteSettingKey(value: unknown): value is SiteSettingKey {
  return (SITE_SETTING_KEYS as readonly unknown[]).includes(value)
}
