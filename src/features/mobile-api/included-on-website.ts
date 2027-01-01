import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { mobileError, mobileJson } from './http'

/**
 * Private training (owner, 30 Dec 2026): a course the member's organization gave them free from its plan that is not
 * in the app (the app shows free recorded courses only) answers every app course route (course, lesson, progress,
 * quiz, assignment) with the same 404 as any course not in the app, the message "Open this course on the website",
 * and two added fields: openOnWebsite: true and url (the course page on the website). Every other course: the old
 * answer, unchanged. `check` takes the member's id from the app's token, never a cookie session.
 */
export const OPEN_ON_WEBSITE = 'Open this course on the website'

export type IncludedOnWebsite = (learnerId: string, slug: string) => Promise<boolean>

const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export async function notInAppAnswer(input: {
  check: IncludedOnWebsite | undefined
  user: AwsVerifiedUser
  slug: string
  origin: (() => string) | undefined
  notInAppMessage: string
}) {
  const valid = typeof input.slug === 'string' && input.slug.length <= 120 && slugPattern.test(input.slug)
  const given = input.check && input.origin && valid ? await input.check(input.user.id, input.slug).catch(() => false) : false
  if (!given) return mobileError(404, 'not_found', input.notInAppMessage)
  return mobileJson({
    error: { code: 'not_found', message: OPEN_ON_WEBSITE },
    openOnWebsite: true,
    message: OPEN_ON_WEBSITE,
    url: new URL(`/learn/courses/${input.slug}`, input.origin!()).toString(),
  }, { status: 404 })
}
