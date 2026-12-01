'use client'

import { useEffect, useRef } from 'react'

const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js'

type TurnstileApi = { reset: (widget?: string | HTMLElement) => void }

/**
 * Sign-up protection (owner, 1 Dec): Cloudflare Turnstile's invisible check inside the sign-up form. Cloudflare adds a
 * hidden `cf-turnstile-response` field to the form, which the server verifies (signup-gate.ts). The script loads with
 * the page's CSP nonce; a token is good for one check, so the widget resets after every attempt.
 */
export function TurnstileWidget({ siteKey, nonce, attempt }: { siteKey: string; nonce: string | null; attempt: unknown }) {
  const box = useRef<HTMLDivElement>(null)
  const first = useRef(true)

  useEffect(() => {
    if (document.querySelector(`script[src="${SCRIPT_SRC}"]`)) return
    const script = document.createElement('script')
    script.src = SCRIPT_SRC
    script.async = true
    script.defer = true
    if (nonce) script.nonce = nonce
    document.head.appendChild(script)
  }, [nonce])

  useEffect(() => {
    if (first.current) { first.current = false; return }
    const turnstile = (window as unknown as { turnstile?: TurnstileApi }).turnstile
    if (turnstile && box.current) turnstile.reset(box.current)
  }, [attempt])

  return <div ref={box} className="cf-turnstile" data-sitekey={siteKey} data-testid="bot-check" />
}
