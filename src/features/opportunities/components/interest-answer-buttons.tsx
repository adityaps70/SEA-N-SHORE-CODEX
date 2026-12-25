'use client'

import Link from 'next/link'
import { useState, useTransition } from 'react'
import { primaryButtonClass, secondaryButtonClass } from '@/components/ui/interactive-styles'
import { answerInterestAction } from '../listing-actions'
import { INTEREST_COPY, REQUESTS_COPY } from '../wording'

/** Accept opens the conversation; Decline tells the member politely, without a reason. */
export function InterestAnswerButtons({ interestId, memberName }: { interestId: string; memberName: string }) {
  const [error, setError] = useState('')
  const [answered, setAnswered] = useState<{ decision: 'accepted' | 'declined'; conversationId: string | null } | null>(null)
  const [pending, startTransition] = useTransition()

  function answer(decision: 'accepted' | 'declined') {
    setError('')
    startTransition(async () => {
      const result = await answerInterestAction(interestId, decision)
      if (result.ok) setAnswered({ decision, conversationId: result.conversationId })
      else setError(result.error)
    })
  }

  if (answered) {
    return answered.conversationId
      ? <Link href={`/messages/${answered.conversationId}`} className={primaryButtonClass}>{INTEREST_COPY.openConversation}</Link>
      : <p role="status" className="text-sm font-semibold text-muted">{REQUESTS_COPY.status.declined}</p>
  }

  return (
    <div>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={pending} onClick={() => answer('accepted')} className={primaryButtonClass}>Accept<span className="sr-only"> {memberName}</span></button>
        <button type="button" disabled={pending} onClick={() => answer('declined')} className={secondaryButtonClass}>Decline<span className="sr-only"> {memberName}</span></button>
      </div>
      {error ? <p role="alert" className="mt-2 max-w-md text-sm font-semibold text-red-700">{error}</p> : null}
    </div>
  )
}
