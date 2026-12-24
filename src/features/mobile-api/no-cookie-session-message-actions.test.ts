import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * No-cookie-session contract (owner, 22 Dec) for batch 3's message routes: POST /messages { action: 'edit' },
 * POST /messages/items/:id/reaction and DELETE /messages/items/:id. The website's versions (features/messaging/actions.ts
 * editMessageAction, setMessageReactionAction, deleteMessageAction) are server actions that find the member from the
 * cookie session; the app's use the messaging service and repository with the bearer member's id.
 */
const FILES = [
  'src/features/mobile-api/messages.ts',
  'src/features/mobile-api/production-messages.ts',
  'src/app/api/mobile/v1/messages/route.ts',
  'src/app/api/mobile/v1/messages/items/[messageId]/route.ts',
  'src/app/api/mobile/v1/messages/items/[messageId]/reaction/route.ts',
]

function valueImports(source: string) {
  return [...source.matchAll(/^import\s+(?!type\s)[^'\n]*from\s+'([^']+)'/gm)].map((match) => match[1]!)
}

function resolve(fromFile: string, specifier: string) {
  const base = specifier.startsWith('@/') ? join('src', specifier.slice(2)) : specifier.startsWith('.') ? join(fromFile, '..', specifier) : null
  if (!base) return null
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((path) => existsSync(path)) ?? null
}

const isServerActionModule = (path: string) => /^\s*['"]use server['"]/.test(readFileSync(path, 'utf8'))
const code = (source: string) => source.replace(/^\s*(\/\/|\*).*$/gm, '')

describe('message edit, react and delete never use the website cookie session', () => {
  it('import no server-action module and name no cookie-bound function', () => {
    const offending = FILES.flatMap((file) => {
      const source = readFileSync(file, 'utf8')
      return [
        ...valueImports(source).flatMap((specifier) => {
          const target = resolve(file, specifier)
          return target && isServerActionModule(target) ? [`${file}: ${specifier} is a server-action module`] : []
        }),
        ...(/\b(requireAwsUser|getAwsVerifiedUser|editMessageAction|setMessageReactionAction|deleteMessageAction|getConversationPeer)\b/.test(code(source))
          ? [`${file}: names a cookie-bound function`] : []),
      ]
    })
    expect(offending).toEqual([])
    expect(isServerActionModule('src/features/messaging/actions.ts')).toBe(true)
  })

  it('wires the messaging service and the participant check, each with the member’s id', () => {
    const wiring = readFileSync('src/features/mobile-api/production-messages.ts', 'utf8')
    expect(wiring).toMatch(/editMessage: \(actorId, input\) => service\.editMessage\(actorId, input\),/)
    expect(wiring).toMatch(/setMessageReaction: \(actorId, messageId, emoji\) => service\.setMessageReaction\(actorId, messageId, emoji\),/)
    expect(wiring).toMatch(/deleteMessage: \(actorId, messageId\) => service\.deleteMessage\(actorId, messageId\),/)
    expect(wiring).toMatch(/findMessage: \(profileId, messageId\) => messagingRepository\.findMessageAccessibleToParticipant\(profileId, messageId\),/)
    const messages = readFileSync('src/features/mobile-api/messages.ts', 'utf8')
    expect(messages).toMatch(/deps\.service\.editMessage\(user\.id, parsed\.data\)/)
    expect(messages).toMatch(/deps\.service\.setMessageReaction\(user\.id, messageId, parsed\.data\.emoji\)/)
    expect(messages).toMatch(/deps\.findMessage\(user\.id, messageId\)/)
    expect(messages).toMatch(/deps\.service\.deleteMessage\(user\.id, messageId\)/)
  })
})
