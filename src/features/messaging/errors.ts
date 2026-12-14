/**
 * The member-facing message for a messaging service error code. Shared by the website's server actions (actions.ts)
 * and the mobile API, so both say the same thing. Not a 'use server' file.
 */
export function messagingErrorMessage(message?: string | null) {
  switch (message) {
    case 'messaging_not_allowed':
      // Round H (H2): the recipient's "Who can message me" choice, or a block.
      return 'This member isn’t accepting messages from you.'
    case 'messaging_recruiter_daily_limit':
      return 'You’ve started 20 new conversations with candidates in the last 24 hours. Try again later.'
    case 'messaging_self_conversation':
      return 'You cannot message yourself.'
    case 'messaging_not_participant':
    case 'messaging_message_not_found':
      return 'This conversation is not available.'
    case 'messaging_invalid_message':
      return 'Enter a message or attach a file before sending.'
    case 'messaging_invalid_reaction':
      return 'Choose one emoji reaction.'
    case 'messaging_reply_unavailable':
      return 'The message you are replying to is no longer available.'
    case 'messaging_action_not_allowed':
      return 'You can only edit or remove messages you sent.'
    case 'messaging_edit_window_expired':
      return 'Messages can only be edited within 5 minutes of sending.'
    case 'messaging_content_blocked':
      return 'This message wasn’t sent because it appears to break Sea N Shore’s community safety rules. Please change it and try again.'
    case 'messaging_idempotency_conflict':
      return 'This message could not be reconciled. Please retry.'
    default:
      return 'We could not update this conversation. Please try again.'
  }
}
