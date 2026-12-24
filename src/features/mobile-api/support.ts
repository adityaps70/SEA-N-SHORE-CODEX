import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import {
  SUPPORT_MEMBER_REPLY_MESSAGES,
  SUPPORT_RATE_LIMITED,
  SUPPORT_REPLY_FAILED,
  SUPPORT_REPLY_SENT,
  SUPPORT_SAVE_FAILED,
  supportRequestSentMessage,
} from '@/features/support/messages'
import type { CreateTicketResult, MemberReplyResult, SupportTicketDetail, SupportTicketSummary } from '@/features/support/repository'
import {
  contactFormSchema,
  SUPPORT_STATUS_LABELS,
  SUPPORT_TOPICS,
  supportTicketReference,
  supportTopicLabel,
  ticketReplySchema,
  type SupportTopic,
} from '@/features/support/topics'
import type { SupportViewer } from '@/features/support/viewer'
import { firstPlainIssue } from '@/lib/validation/plain-messages'
import { mobileError, mobileJson, readMobileJsonBody } from './http'

/**
 * Mobile app (API v1, batch 7): Help › Contact and Help › My requests, as the website's pages show them. A member sees
 * and answers only their own requests; replies from Sea N Shore read "Sea N Shore support" (no staff name), as on the
 * website. New requests and replies are saved with their queued email, which the outbox worker sends.
 *
 * GET  /support                     { topics: [{ id, label }], name, email }   the form, prefilled as the website does
 * GET  /support/requests            { requests: MobileSupportRequestSummary[] }
 * GET  /support/requests/:id        { request: MobileSupportRequest }
 * POST /support                     { action: 'create', topic, message, name?, email? } → { requestId, reference, message }
 *                                   { action: 'reply', requestId, message } → { message }
 *
 * Every message goes through POST /support, one exact path (the edge firewall lets member text through there; batch 2).
 */

export type MobileSupportRequestSummary = {
  id: string
  reference: string
  topic: SupportTopic
  topicLabel: string
  status: SupportTicketSummary['status']
  statusLabel: string
  createdAt: string
  lastMessageAt: string
  preview: string
}

export type MobileSupportRequest = Omit<MobileSupportRequestSummary, 'lastMessageAt' | 'preview'> & {
  closedAt: string | null
  canReply: boolean
  messages: { id: string; fromSupport: boolean; body: string; createdAt: string }[]
}

export type MobileSupportDependencies = {
  viewer: (profileId: string, email: string | null) => Promise<SupportViewer>
  list: (profileId: string) => Promise<SupportTicketSummary[]>
  get: (profileId: string, ticketId: string) => Promise<SupportTicketDetail | null>
  create: (ticket: { senderProfileId: string; senderName: string; senderEmail: string; ipHash: string | null; topic: SupportTopic; body: string }) => Promise<CreateTicketResult>
  reply: (profileId: string, ticketId: string, body: string) => Promise<MemberReplyResult>
  ipHash: (request: Request) => string | null
  /** Refreshes the website's My requests pages after a change (best effort). */
  refresh: (ticketId: string) => void
}

const uuid = z.string().uuid()
const actionBody = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('create'),
    topic: z.string().max(40),
    message: z.string().max(20_000),
    name: z.string().max(500).optional(),
    email: z.string().max(500).optional(),
  }).strict(),
  z.object({ action: z.literal('reply'), requestId: z.string().max(64), message: z.string().max(20_000) }).strict(),
])
const NOT_FOUND = SUPPORT_MEMBER_REPLY_MESSAGES.not_found
const CONTACT_LABELS = { name: 'Name', email: 'Email address', topic: 'Topic', message: 'Message' }

function errorCode(error: unknown) {
  return (error as { code?: string } | null)?.code ?? (error instanceof Error ? error.name : 'unknown')
}

const summary = (ticket: Pick<SupportTicketSummary, 'id' | 'topic' | 'status' | 'createdAt'>) => ({
  id: ticket.id,
  reference: supportTicketReference(ticket.id),
  topic: ticket.topic,
  topicLabel: supportTopicLabel(ticket.topic),
  status: ticket.status,
  statusLabel: SUPPORT_STATUS_LABELS[ticket.status],
  createdAt: ticket.createdAt,
})

export function createMobileSupport(deps: MobileSupportDependencies) {
  async function viewerOf(user: AwsVerifiedUser): Promise<SupportViewer> {
    // As the website: when the profile cannot be read, the form still opens with what the sign-in carries.
    return deps.viewer(user.id, user.email).catch(() => ({ profileId: user.id, name: '', email: '' }))
  }

  async function create(user: AwsVerifiedUser, request: Request, input: { topic: string; message: string; name?: string; email?: string }) {
    const viewer = await viewerOf(user)
    const parsed = contactFormSchema.safeParse({
      name: input.name ?? viewer.name,
      email: input.email ?? viewer.email,
      topic: input.topic,
      message: input.message,
      website: '',
    })
    if (!parsed.success) return mobileError(400, 'invalid_request', firstPlainIssue(parsed.error, 'Please check your message and try again.', CONTACT_LABELS))
    try {
      const result = await deps.create({
        senderProfileId: user.id,
        senderName: parsed.data.name,
        senderEmail: parsed.data.email,
        ipHash: deps.ipHash(request),
        topic: parsed.data.topic,
        body: parsed.data.message,
      })
      if (!result.ok) return mobileError(429, 'rate_limited', SUPPORT_RATE_LIMITED)
      deps.refresh(result.ticketId)
      const reference = supportTicketReference(result.ticketId)
      return mobileJson({ requestId: result.ticketId, reference, message: supportRequestSentMessage(reference) }, { status: 201 })
    } catch (error) {
      console.error('[mobile_support_ticket_create_failed]', { code: errorCode(error) })
      return mobileError(500, 'server_error', SUPPORT_SAVE_FAILED)
    }
  }

  async function reply(user: AwsVerifiedUser, input: { requestId: string; message: string }) {
    if (!uuid.safeParse(input.requestId).success) return mobileError(404, 'not_found', NOT_FOUND)
    const parsed = ticketReplySchema.safeParse({ body: input.message })
    if (!parsed.success) return mobileError(400, 'invalid_request', firstPlainIssue(parsed.error, 'Write your reply.'))
    try {
      const result = await deps.reply(user.id, input.requestId, parsed.data.body)
      if (!result.ok) {
        const message = SUPPORT_MEMBER_REPLY_MESSAGES[result.reason]
        if (result.reason === 'not_found') return mobileError(404, 'not_found', message)
        if (result.reason === 'closed') return mobileError(409, 'conflict', message)
        return mobileError(429, 'rate_limited', message)
      }
      deps.refresh(input.requestId)
      return mobileJson({ message: SUPPORT_REPLY_SENT })
    } catch (error) {
      console.error('[mobile_support_ticket_reply_failed]', { code: errorCode(error) })
      return mobileError(500, 'server_error', SUPPORT_REPLY_FAILED)
    }
  }

  return {
    async form(user: AwsVerifiedUser) {
      const viewer = await viewerOf(user)
      return mobileJson({ topics: SUPPORT_TOPICS.map(({ id, label }) => ({ id, label })), name: viewer.name, email: viewer.email })
    },

    async list(user: AwsVerifiedUser) {
      const tickets = await deps.list(user.id)
      return mobileJson({
        requests: tickets.map((ticket): MobileSupportRequestSummary => ({ ...summary(ticket), lastMessageAt: ticket.lastMessageAt, preview: ticket.preview })),
      })
    },

    async request(user: AwsVerifiedUser, ticketId: string) {
      const ticket = uuid.safeParse(ticketId).success ? await deps.get(user.id, ticketId) : null
      if (!ticket) return mobileError(404, 'not_found', NOT_FOUND)
      const request: MobileSupportRequest = {
        ...summary(ticket),
        closedAt: ticket.closedAt,
        canReply: ticket.status !== 'closed',
        messages: ticket.messages.map((message) => ({ id: message.id, fromSupport: message.authorRole === 'admin', body: message.body, createdAt: message.createdAt })),
      }
      return mobileJson({ request })
    },

    async action(user: AwsVerifiedUser, request: Request) {
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const parsed = actionBody.safeParse(body.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Write your message.')
      return parsed.data.action === 'create' ? create(user, request, parsed.data) : reply(user, parsed.data)
    },
  }
}
