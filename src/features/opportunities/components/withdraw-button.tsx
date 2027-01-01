'use client'

import { useState, useTransition } from 'react'
import { secondaryButtonClass } from '@/components/ui/interactive-styles'
import { withdrawInterestAction } from '../member-actions'

export function WithdrawButton({ interestId, about }: { interestId: string; about: string }) {
  const [error, setError] = useState('')
  const [pending, startTransition] = useTransition()
  return (
    <div>
      <button
        type="button"
        disabled={pending}
        onClick={() => {
          setError('')
          startTransition(async () => {
            const result = await withdrawInterestAction(interestId)
            if (!result.ok) setError(result.error)
          })
        }}
        className={secondaryButtonClass}
      >
        Withdraw<span className="sr-only"> {about}</span>
      </button>
      {error ? <p role="alert" className="mt-2 text-sm font-semibold text-red-700">{error}</p> : null}
    </div>
  )
}
