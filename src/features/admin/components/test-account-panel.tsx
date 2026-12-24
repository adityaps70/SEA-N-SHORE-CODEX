'use client'

import { useActionState } from 'react'
import { Button } from '@/components/ui/button'
import { setTestAccountAction, type TestAccountActionState } from '../test-account-actions'

const idle: TestAccountActionState = { status: 'idle', revision: 0 }
const fieldClass = 'mt-1 w-full rounded-lg border border-mist-200 bg-white px-3 py-2 text-sm text-navy-950 outline-none focus:border-ocean-400 focus:ring-2 focus:ring-ocean-100'

/**
 * Test / tutorial accounts (migration 0125): Admin › Users › a member › "Test / tutorial account". Switching it on
 * hides the account from other members (people search, suggestions, the @-mention and photo-tag pickers, community
 * member lists, the sitemap and member counts); the account still signs in and uses everything, and its owner and
 * administrators still open its profile. A reason is required; the server checks the admin authenticator again and
 * writes the change to this account's history.
 */
export function TestAccountPanel({ profileId, testAccount }: { profileId: string; testAccount: boolean }) {
  const [state, formAction, pending] = useActionState(setTestAccountAction, idle)
  return (
    <section aria-labelledby="test-account-heading" className="rounded-xl border border-mist-100 bg-white p-4">
      <h3 id="test-account-heading" className="text-base font-semibold text-navy-950">Test / tutorial account</h3>
      <p className="mt-1 text-sm text-muted">
        {testAccount
          ? 'This account is marked as a test / tutorial account. Other members cannot find it in people search, suggestions, @-mention and community pickers, the sitemap or member counts. It still signs in and uses everything.'
          : 'For an account Sea N Shore keeps for testing or recording tutorials. Other members will no longer find it in people search, suggestions, @-mention and community pickers, the sitemap or member counts. It still signs in and uses everything, and its owner and administrators can still open it.'}
      </p>
      <form action={formAction} className="mt-3 grid gap-3">
        <input type="hidden" name="profileId" value={profileId} />
        <input type="hidden" name="testAccount" value={testAccount ? 'off' : 'on'} />
        <label className="text-sm font-medium text-navy-900">
          Reason (for the audit log)
          <textarea name="reason" required minLength={5} maxLength={500} rows={2} className={fieldClass} />
        </label>
        <div>
          <Button type="submit" size="sm" variant={testAccount ? 'secondary' : 'primary'} disabled={pending}>
            {pending ? 'Saving…' : testAccount ? 'Turn off test / tutorial account' : 'Mark as test / tutorial account'}
          </Button>
        </div>
        <p role="status" aria-live="polite" className={`text-sm ${state.status === 'error' ? 'text-red-700' : 'text-emerald-800'}`}>
          {state.status === 'idle' ? '' : state.message}
        </p>
      </form>
    </section>
  )
}
