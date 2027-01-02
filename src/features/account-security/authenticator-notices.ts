import { createResendEmailClient, loadResendApiKey, type ResendEmailClient } from '@/lib/email/resend'
import { withEmailSuppression } from '@/lib/email/suppression'
import { DEFAULT_PUBLIC_SITE_URL } from '@/config/public-site'
import { paragraph, renderEmailFrame, steps } from '@/features/email-design/frame'
import { ACCOUNT_EMAIL_FROM, securityWarningNote } from './security-emails'

/**
 * Admin two-step: the security emails a member gets when their authenticator app is replaced, or when a Sea N Shore
 * administrator resets their two-step verification. Sent straight away (best effort, once: the idempotency key is the
 * audit event), so the member hears at once; a failed send is logged by code only and never undoes the change.
 */
export type AuthenticatorNoticeKind = 'replaced' | 'reset_by_admin'

type Sender = Pick<ResendEmailClient, 'sendEmail'>

export function authenticatorNotice(kind: AuthenticatorNoticeKind, siteUrl: string = process.env.NEXT_PUBLIC_SITE_URL || DEFAULT_PUBLIC_SITE_URL) {
  const site = siteUrl.trim().replace(/\/+$/, '')
  const support = `${site}/contact`
  const security = `${site}/settings/security`
  const copy = kind === 'replaced'
    ? {
      subject: 'Your Sea N Shore authenticator app was changed',
      lead: 'The authenticator app on your Sea N Shore account was replaced with a new one. Your other devices were signed out.',
    }
    : {
      subject: 'Sea N Shore reset your two-step verification',
      lead: 'A Sea N Shore administrator reset the two-step verification on your account, and every device was signed out. Sign in with your password, then set up an authenticator app again.',
    }
  const warning = 'If this wasn’t you, contact support straight away.'
  return {
    subject: copy.subject,
    text: [copy.lead, `Two-step verification: ${security}`, `${warning} ${support}`, 'You get this email because it is the address on your Sea N Shore account.'].join('\n\n'),
    html: renderEmailFrame({
      siteUrl: site,
      area: 'Security',
      preheader: kind === 'replaced' ? 'Your other devices were signed out.' : 'Sign in with your password, then set up an authenticator app again.',
      tag: ['Security alert', 'red'],
      title: kind === 'replaced' ? 'Your authenticator app was changed' : 'Your two-step verification was reset',
      body: kind === 'replaced'
        ? paragraph(copy.lead) + securityWarningNote()
        : paragraph('A Sea N Shore administrator reset the two-step verification on your account, and every device was signed out.')
          + steps(['Sign in with your password.', 'Set up an authenticator app again.'])
          + securityWarningNote(),
      cta: [kind === 'replaced' ? 'Check two-step verification' : 'Set up two-step verification', security],
      second: ['Contact support', support],
      why: 'You get this email because it is the address on your Sea N Shore account.',
    }),
  }
}

/** Sends the notice. Returns false (and logs the code only) when it could not be sent; the change stands. */
export async function sendAuthenticatorNotice(input: {
  kind: AuthenticatorNoticeKind
  to: string | null
  idempotencyKey: string
  sender?: Sender | null
}): Promise<boolean> {
  if (!input.to) return false
  try {
    let sender = input.sender
    if (sender === undefined) {
      const key = await loadResendApiKey()
      sender = key ? withEmailSuppression(createResendEmailClient({ apiKey: key })) : null
    }
    if (!sender) return false
    const email = authenticatorNotice(input.kind)
    await sender.sendEmail({
      from: ACCOUNT_EMAIL_FROM,
      to: input.to,
      subject: email.subject,
      text: email.text,
      html: email.html,
      idempotencyKey: input.idempotencyKey,
      tags: [{ name: 'category', value: `authenticator_${input.kind}` }],
    })
    return true
  } catch (error) {
    console.warn('[authenticator_notice_failed]', { kind: input.kind, code: error instanceof Error ? error.name.slice(0, 60) : 'unknown' })
    return false
  }
}
