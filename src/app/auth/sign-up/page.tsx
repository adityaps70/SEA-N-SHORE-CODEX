import type { Metadata } from 'next'
import { cookies, headers } from 'next/headers'
import { turnstileSiteKey } from '@/features/auth/signup-gate-runtime'
import { CONTENT_SECURITY_POLICY_HEADER } from '@/lib/security/content-security-policy'
import { nonceFromContentSecurityPolicy } from '@/lib/security/csp-reporter-script'
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { AuthForm } from "@/features/auth/components/auth-form";
import { AuthMethodLinks } from "@/features/auth/components/auth-method-links";
import { AuthShell } from "@/features/auth/components/auth-shell";
import { confirmSignUp, resendConfirmationCode, signUp } from "@/features/auth/actions";
import { getCognitoEnvironment } from "@/lib/env";
import { OAuthErrorNotice } from "@/components/feedback/oauth-error-notice";
import { LEGACY_CLAIM_EMAIL_COOKIE } from "@/features/auth/legacy-claim";
import { AUTH_EMAIL_RATE_LIMITED_MESSAGE } from "@/lib/errors/user-messages";
import { continueIfSignedIn } from "@/features/auth/queries";

export const metadata: Metadata = { title: 'Create your account' }

export default async function SignUpPage({
  searchParams,
}: {
  searchParams: Promise<{ confirm?: string; email?: string; resent?: string; resendError?: string; oauthError?: string; legacy?: string }>;
}) {
  const params = await searchParams;
  const confirming = params.confirm === "1";
  if (!confirming) await continueIfSignedIn({ error: params.oauthError });
  const googleEnabled = getCognitoEnvironment().AWS_COGNITO_GOOGLE_ENABLED;
  // Sign-up protection (owner 1 Dec): Cloudflare Turnstile, loaded with this page's CSP nonce.
  const siteKey = turnstileSiteKey();
  const botCheck = siteKey ? { siteKey, nonce: nonceFromContentSecurityPolicy((await headers()).get(CONTENT_SECURITY_POLICY_HEADER)) } : null;
  const claimEmail = params.legacy === "1"
    ? (await cookies()).get(LEGACY_CLAIM_EMAIL_COOKIE)?.value
    : undefined;

  return (
    <AuthShell>
      {confirming ? (
        <>
          <p className="mt-4 leading-7 text-muted">Enter the confirmation code sent to your email address.</p>
          {params.resent === "1" && (
            <p role="status" className="mt-4 rounded-lg bg-mist-50 px-4 py-3 text-sm text-ocean-700">
              A new confirmation code has been sent.
            </p>
          )}
          {(params.resendError === "1" || params.resendError === "limited") && (
            <p role="alert" className="mt-4 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">
              {params.resendError === "limited"
                ? AUTH_EMAIL_RATE_LIMITED_MESSAGE
                : "We could not resend the confirmation code. Please try again shortly."}
            </p>
          )}
          <AuthForm mode="confirm-sign-up" action={confirmSignUp} initialEmail={params.email} />
          <form action={resendConfirmationCode} className="mt-3">
            <input type="hidden" name="email" value={params.email ?? ""} />
            <Button type="submit" variant="secondary" className="w-full max-md:rounded-full">
              Resend confirmation code
            </Button>
          </form>
        </>
      ) : (
        <>
          <OAuthErrorNotice code={params.oauthError} />
          {claimEmail ? (
            <div className="mt-4 rounded-xl bg-mist-50 p-4 text-sm leading-6 text-muted">
              <strong className="text-navy-950">Restored profile claim:</strong>{' '}
              create a new password using your old registered email. After email verification and sign-in,
              your restored profile will be connected automatically.
            </div>
          ) : null}
          {/* Phones: Google first (when enabled), then "or" and the email form. */}
          <AuthForm
            mode="sign-up"
            action={signUp}
            botCheck={botCheck}
            initialEmail={claimEmail}
            lead={<AuthMethodLinks intent="sign-up" googleEnabled={googleEnabled} placement="above" />}
          />
          <AuthMethodLinks intent="sign-up" googleEnabled={googleEnabled} />
          {/* Dec 2026: the age and terms notice covers email and Google sign-up; onboarding asks for the recorded tick. */}
          <p className="mt-4 text-xs leading-5 text-muted max-md:text-center">
            Sea N Shore is for people aged 18 and over. By creating an account you agree to our{' '}
            <Link href="/terms" className="font-semibold text-ocean-700 underline-offset-2 hover:underline">Terms of Use</Link>
            {' '}and{' '}
            <Link href="/privacy" className="font-semibold text-ocean-700 underline-offset-2 hover:underline">Privacy Policy</Link>.
          </p>
        </>
      )}
      <p className="mt-6 text-sm text-muted max-md:text-center max-md:text-base max-md:text-navy-950">
        Already have an account?{" "}
        <Link href="/auth/sign-in" className="font-semibold text-ocean-700 underline-offset-2 hover:text-navy-950 hover:underline max-md:inline-flex max-md:min-h-11 max-md:items-center">Sign in</Link>
      </p>
    </AuthShell>
  );
}
