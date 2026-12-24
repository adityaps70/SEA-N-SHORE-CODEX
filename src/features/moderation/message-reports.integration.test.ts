import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { createAdminRepository } from '@/features/admin/repository'
import { createTermsAcceptanceRepository } from '@/features/legal/terms-acceptance'
import { createMessagingRepository } from '@/features/messaging/repository'
import { createModerationRepository } from './repository'

/**
 * Safety for the apps (Dec 2026, migration 0123) against the real schema (PGlite): reporting one message, the two new
 * reasons, automated flags on messages, the reporter's view, Admin › Moderation, and terms acceptance. The same
 * reports are also made against a database without 0123, which a release can run ahead of: nothing may be lost there.
 * Placeholder data only.
 */
type Row = Record<string, unknown>

function harness() {
  let db: TestDatabase
  const run = (text: string, values?: readonly unknown[]) => db.query(text, values ? [...values] : undefined) as Promise<Row[]>
  const transaction = async <T,>(work: (query: typeof run) => Promise<T>) => db.transaction((query) => work(query as typeof run))
  let sequence = 0

  async function profile(name: string) {
    sequence += 1
    const [row] = await run(
      `insert into public.profiles (id, full_name, slug, profile_type, headline, summary, onboarding_completed_at)
       values (gen_random_uuid(), $1, $2, 'seafarer', 'Placeholder headline', 'Placeholder summary for a test member.', now())
       returning id`,
      [name, `placeholder-member-${sequence}`],
    )
    return String(row!.id)
  }

  async function conversationWithMessage(sender: string, recipient: string, body: string) {
    const messaging = createMessagingRepository({ query: run })
    const conversationId = await messaging.insertDirectConversation(sender, recipient)
    await run(
      `insert into public.conversation_participants (conversation_id, profile_id) values ($1, $2), ($1, $3) on conflict do nothing`,
      [conversationId, sender, recipient],
    )
    const message = await messaging.insertMessage({ conversationId, senderProfileId: sender, clientMessageId: randomUUID(), body })
    return { conversationId: String(conversationId), messageId: String(message.id) }
  }

  return {
    async open(options: { skipMigrations?: readonly string[] } = {}) {
      db = await createTestDatabase(options)
    },
    close: () => db?.close(),
    run,
    transaction,
    profile,
    conversationWithMessage,
    moderation: () => createModerationRepository({ query: run }),
    messaging: () => createMessagingRepository({ query: run }),
    admin: () => createAdminRepository({ query: run, transaction, countrySchemaReady: async () => true }),
    terms: () => createTermsAcceptanceRepository({ query: run }),
  }
}

describe('with migration 0123', () => {
  const h = harness()
  let administrator = ''
  let sender = ''
  let recipient = ''
  let outsider = ''

  beforeAll(async () => {
    await h.open()
    administrator = await h.profile('Placeholder Admin')
    await h.run(`insert into public.user_roles (user_id, role) values ($1, 'administrator')`, [administrator])
    sender = await h.profile('Placeholder Sender')
    recipient = await h.profile('Placeholder Recipient')
    outsider = await h.profile('Placeholder Outsider')
  }, 120_000)

  afterAll(async () => {
    await h.close()
  })

  it('stores a report on one message, made by someone in the conversation, with a new reason', async () => {
    const { messageId } = await h.conversationWithMessage(sender, recipient, 'Placeholder message that the recipient reports.')

    await h.moderation().reportContent({ reporterId: recipient, targetType: 'message', targetId: messageId, reason: 'sexual_content', details: 'Placeholder details.' })

    const rows = await h.run(`select target_type, target_id, reporter_id, reason, details from public.content_reports where target_id = $1`, [messageId])
    expect(rows).toEqual([{ target_type: 'message', target_id: messageId, reporter_id: recipient, reason: 'sexual_content', details: 'Placeholder details.' }])
  })

  it('refuses a report from someone outside the conversation, and on one’s own message', async () => {
    const { messageId } = await h.conversationWithMessage(sender, recipient, 'Placeholder private message.')

    await expect(h.moderation().reportContent({ reporterId: outsider, targetType: 'message', targetId: messageId, reason: 'harassment', details: null }))
      .rejects.toThrow('moderation_target_unavailable')
    await expect(h.moderation().reportContent({ reporterId: sender, targetType: 'message', targetId: messageId, reason: 'harassment', details: null }))
      .rejects.toThrow('moderation_self_report_forbidden')
  })

  it('marks the message as reported for the reporter only', async () => {
    const { conversationId, messageId } = await h.conversationWithMessage(sender, recipient, 'Placeholder message to hide from the reporter.')
    await h.moderation().reportContent({ reporterId: recipient, targetType: 'message', targetId: messageId, reason: 'harassment', details: null })

    const forRecipient = await h.messaging().listMessageRows({ conversationId, viewerProfileId: recipient, limit: 10 })
    const forSender = await h.messaging().listMessageRows({ conversationId, viewerProfileId: sender, limit: 10 })
    expect(forRecipient.find((row) => row.id === messageId)?.reported_by_viewer).toBe(true)
    expect(forSender.find((row) => row.id === messageId)?.reported_by_viewer).toBe(false)
  })

  it('takes an automated flag on a message, and shows the case to platform administrators first', async () => {
    const { messageId } = await h.conversationWithMessage(sender, recipient, 'Placeholder message the filter flags.')
    await h.moderation().flagContentAutomatically({ targetType: 'message', targetId: messageId, reason: 'scam', details: '[AUTOMATED MODERATION]\nPlaceholder' })

    const cases = await h.admin().listModerationCases(administrator, { status: 'open', targetType: 'message', limit: 50 })
    const flagged = cases.find((entry) => entry.targetId === messageId)
    expect(flagged).toMatchObject({
      targetType: 'message',
      title: 'Private message from Placeholder Sender',
      excerpt: 'Placeholder message the filter flags.',
      targetState: 'visible',
      owner: { id: sender },
    })
  })

  it('lets a platform administrator remove and restore a reported message', async () => {
    const { messageId } = await h.conversationWithMessage(sender, recipient, 'Placeholder message to remove.')
    await h.moderation().reportContent({ reporterId: recipient, targetType: 'message', targetId: messageId, reason: 'threats_or_violence', details: null })

    await h.admin().moderateContent(administrator, { targetType: 'message', targetId: messageId, action: 'remove', note: 'Placeholder note.' })
    expect((await h.run(`select deleted_at from public.messages where id = $1`, [messageId]))[0]!.deleted_at).not.toBeNull()

    await h.admin().moderateContent(administrator, { targetType: 'message', targetId: messageId, action: 'restore', note: null })
    expect((await h.run(`select deleted_at from public.messages where id = $1`, [messageId]))[0]!.deleted_at).toBeNull()
  })

  it('hides a reported post from the reporter’s feed using "Hide post"', async () => {
    const [post] = await h.run(`insert into public.posts (author_id, category, body, post_type) values ($1, 'technical_discussion', 'Placeholder post body.', 'standard') returning id`, [sender])
    const postId = String(post!.id)

    await h.moderation().reportContent({ reporterId: recipient, targetType: 'post', targetId: postId, reason: 'spam', details: null })

    expect(await h.run(`select user_id from public.post_hides where post_id = $1`, [postId])).toEqual([{ user_id: recipient }])
  })

  it('records terms acceptance once per version', async () => {
    const member = await h.profile('Placeholder New Member')
    expect(await h.terms().hasAccepted(member)).toBe(false)
    expect(await h.terms().record(member, 'web_onboarding')).toBe(true)
    expect(await h.terms().record(member, 'app')).toBe(true)

    expect(await h.terms().hasAccepted(member)).toBe(true)
    const rows = await h.run(`select terms_version, source from public.terms_acceptances where profile_id = $1`, [member])
    expect(rows).toEqual([{ terms_version: '2026-12-13', source: 'web_onboarding' }])
  })
})

describe('before migration 0123 (a release ahead of the database)', () => {
  const h = harness()
  let sender = ''
  let recipient = ''

  beforeAll(async () => {
    // 0127 adds a column to 0123's apple_sign_ins, so it cannot run without 0123 either.
    await h.open({ skipMigrations: ['0123_message_reports_terms_acceptance.sql', '0127_apple_sign_in_client_id.sql'] })
    sender = await h.profile('Placeholder Sender')
    recipient = await h.profile('Placeholder Recipient')
  }, 120_000)

  afterAll(async () => {
    await h.close()
  })

  it('keeps a message report as a report on the sender’s profile that names and quotes the message', async () => {
    const { messageId } = await h.conversationWithMessage(sender, recipient, 'Placeholder message reported before 0123.')

    await h.moderation().reportContent({ reporterId: recipient, targetType: 'message', targetId: messageId, reason: 'threats_or_violence', details: 'Placeholder details.' })

    const rows = await h.run(`select target_type, target_id, reporter_id, reason, details from public.content_reports where reporter_id = $1`, [recipient])
    expect(rows).toEqual([{
      target_type: 'profile',
      target_id: sender,
      reporter_id: recipient,
      reason: 'harassment',
      details: `[REPORTED MESSAGE ${messageId}]\nMessage: Placeholder message reported before 0123.\nReason: Threats or violence\nPlaceholder details.`,
    }])
  })

  it('keeps a post report with a new reason under its nearest older reason', async () => {
    const [post] = await h.run(`insert into public.posts (author_id, category, body, post_type) values ($1, 'technical_discussion', 'Placeholder post body.', 'standard') returning id`, [sender])
    const postId = String(post!.id)

    await h.moderation().reportContent({ reporterId: recipient, targetType: 'post', targetId: postId, reason: 'sexual_content', details: null })

    const rows = await h.run(`select target_type, reason, details from public.content_reports where target_id = $1`, [postId])
    expect(rows).toEqual([{ target_type: 'post', reason: 'inappropriate_content', details: 'Reason: Sexual content' }])
  })

  it('still lists messages (nobody has reported one as a message yet) and skips terms acceptance quietly', async () => {
    const { conversationId } = await h.conversationWithMessage(sender, recipient, 'Placeholder message listed before 0123.')
    const rows = await h.messaging().listMessageRows({ conversationId, viewerProfileId: recipient, limit: 10 })
    expect(rows.every((row) => row.reported_by_viewer === false)).toBe(true)

    expect(await h.terms().record(recipient, 'web_onboarding')).toBe(false)
    expect(await h.terms().hasAccepted(recipient)).toBeNull()
  })

  it('refuses an automated flag on a message with a check violation, which the messaging service logs and ignores', async () => {
    const { messageId } = await h.conversationWithMessage(sender, recipient, 'Placeholder message the filter flags.')
    await expect(h.moderation().flagContentAutomatically({ targetType: 'message', targetId: messageId, reason: 'scam', details: 'Placeholder' }))
      .rejects.toMatchObject({ code: '23514' })
  })
})
