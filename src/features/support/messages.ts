/**
 * Round H (H7): the words a member sees when they send a support message or reply to their own request. Shared by the
 * website's Contact form and request pages (actions.ts) and the app's support routes (batch 7), so both answer the
 * same way. Never includes the member's message, name or address.
 */
export const SUPPORT_RATE_LIMITED = 'You have sent several messages in a short time. Please wait an hour and try again, or email us directly.'
export const SUPPORT_SAVE_FAILED = 'Your message could not be sent just now. It is still here; please try again in a minute.'

export const SUPPORT_MEMBER_REPLY_MESSAGES = {
  not_found: 'This request could not be found. Open it again from Help › My requests.',
  closed: 'This request is closed. Send a new message from the Contact page if you still need help.',
  rate_limited: 'You have sent many replies in a short time. Please wait an hour and try again.',
} as const

export const SUPPORT_REPLY_SENT = 'Your reply has been sent. We will answer by email and here.'
export const SUPPORT_REPLY_FAILED = 'Your reply could not be sent just now. It is still here; please try again in a minute.'

/** The start of a message opened from an Opportunities listing: its name on one line, whatever the address held. */
export function listingMessageStart(listing: string) {
  const name = listing.replace(/\s+/g, ' ').trim().slice(0, 200)
  return name ? `About the Opportunities listing “${name}”:\n\n` : ''
}

/** A signed-in member's new request was saved. */
export function supportRequestSentMessage(reference: string) {
  return `Thanks, your message has been sent (reference ${reference}). We reply by email and you can follow it under Help › My requests.`
}
