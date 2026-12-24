import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * The edge firewall's cross-site-scripting body rule is relaxed only for exact app paths agreed with Architecture
 * (Dec 2026), with every id in the JSON body. For messages that is POST /api/mobile/v1/messages: message text must
 * reach the server through that one route file and no other.
 */
const ROOT = join(process.cwd(), 'src/app/api/mobile/v1')

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return routeFiles(path)
    return name === 'route.ts' ? [path] : []
  })
}

describe('message text path (edge firewall exemption)', () => {
  it('sends message text only from POST /api/mobile/v1/messages', () => {
    const senders = routeFiles(ROOT).filter((file) => readFileSync(file, 'utf8').includes('mobileMessages.send('))
    expect(senders.map((file) => relative(ROOT, file))).toEqual(['messages/route.ts'])
    const source = readFileSync(join(ROOT, 'messages/route.ts'), 'utf8')
    expect(source).toMatch(/export const POST = withMobileAuth\(verifyMobileRequest, async \(\{ user, request \}\) => \{\n  const action = await mobileBodyAction\(request\)\n  if \(action === 'send_post'\) return mobileShare\.sendPost\(user, request\)\n  if \(action === 'edit'\) return mobileMessages\.edit\(user, request\)\n  return mobileMessages\.send\(user, request\)\n\}\)/)
  })

  it('edits message text only from POST /api/mobile/v1/messages (batch 3)', () => {
    const editors = routeFiles(ROOT).filter((file) => readFileSync(file, 'utf8').includes('mobileMessages.edit('))
    expect(editors.map((file) => relative(ROOT, file))).toEqual(['messages/route.ts'])
    // Reactions and deletes carry no text: their per-message routes take no message body.
    for (const path of ['messages/items/[messageId]/route.ts', 'messages/items/[messageId]/reaction/route.ts']) {
      const route = readFileSync(join(ROOT, path), 'utf8')
      expect(route).not.toMatch(/mobileMessages\.(send|edit)\(/)
    }
  })

  it('sends a post to a connection (its note is message text) only from POST /api/mobile/v1/messages', () => {
    const senders = routeFiles(ROOT).filter((file) => readFileSync(file, 'utf8').includes('mobileShare.sendPost('))
    expect(senders.map((file) => relative(ROOT, file))).toEqual(['messages/route.ts'])
  })

  it('keeps the conversation routes free of message text', () => {
    const thread = readFileSync(join(ROOT, 'messages/[conversationId]/route.ts'), 'utf8')
    expect(thread).not.toMatch(/export const (POST|PUT|PATCH)/)
  })
})

describe('comment text path (edge firewall exemption)', () => {
  it('has POST /api/mobile/v1/comments, the exact path the firewall exempts, with every id in the body', () => {
    const source = readFileSync(join(ROOT, 'comments/route.ts'), 'utf8')
    expect(source).toMatch(/export const POST = withMobileAuth\(verifyMobileRequest, async \(\{ user, request \}\) => mobilePostInteractions\.comment\(user, request\)\)/)
    const edge = readFileSync(join(process.cwd(), 'infra/aws/app/edge.tf'), 'utf8')
    expect(edge).toContain('regex_string = "^/api/mobile/v1/(messages|reports|posts|comments|account/delete|profile|support|learn/answers)$"')
  })

  it('sends comment text only from the two comment routes', () => {
    const senders = routeFiles(ROOT).filter((file) => /mobilePostInteractions\.comment(OnPost)?\(/.test(readFileSync(file, 'utf8')))
    expect(senders.map((file) => relative(ROOT, file)).sort()).toEqual(['comments/route.ts', 'posts/[id]/comments/route.ts'])
  })
})

// Batches 2 and 8 (Jan 2027 route plan): `profile`, `support` and `learn/answers` join the exemption above in one firewall
// change (owner, 22 Dec; applied with the mobile edge runner). The learn/answers route itself ships with batch 8.
describe('profile text path (edge firewall exemption)', () => {
  it('takes every profile change at POST /api/mobile/v1/profile and nowhere else', () => {
    const source = readFileSync(join(ROOT, 'profile/route.ts'), 'utf8')
    // Batch 2: finishing onboarding ({ action: 'onboard', … }) and changing the username ({ action: 'username', … },
    // owner 22 Dec) share the path; every other action is a profile change.
    expect(source).toMatch(/export const POST = withMobileAuth\(verifyMobileRequest, async \(\{ user, request \}\) => \{\n(  \/\/ [^\n]*\n)+  const action = await mobileBodyAction\(request\)\n  if \(action === 'onboard'\) return mobileOnboarding\.complete\(user, request\)\n  if \(action === 'username'\) return mobileOnboarding\.changeUsername\(user, request\)\n  return mobileProfileEdit\.change\(user, request\)\n\}\)/)
    const changers = routeFiles(ROOT).filter((file) => readFileSync(file, 'utf8').includes('mobileProfileEdit.change('))
    expect(changers.map((file) => relative(ROOT, file))).toEqual(['profile/route.ts'])
  })

  it('finishes onboarding (the member’s name, headline and other profile text) only from POST /api/mobile/v1/profile', () => {
    const senders = routeFiles(ROOT).filter((file) => readFileSync(file, 'utf8').includes('mobileOnboarding.complete('))
    expect(senders.map((file) => relative(ROOT, file))).toEqual(['profile/route.ts'])
    // The username change (a free-text username) also arrives only at POST /api/mobile/v1/profile.
    const usernameChangers = routeFiles(ROOT).filter((file) => readFileSync(file, 'utf8').includes('mobileOnboarding.changeUsername('))
    expect(usernameChangers.map((file) => relative(ROOT, file))).toEqual(['profile/route.ts'])
    // The onboarding and username reads take no text body.
    for (const path of ['onboarding/route.ts', 'profile/username/route.ts']) {
      expect(readFileSync(join(ROOT, path), 'utf8'), path).not.toMatch(/export const (POST|PUT|PATCH)/)
    }
  })
})

describe('post text path (edge firewall exemption)', () => {
  it('publishes and edits posts only from POST /api/mobile/v1/posts, the exact path the firewall exempts', () => {
    // Batch 1: the route takes a new post, or { action: 'edit', postId, body } (features/mobile-api/post-menu.ts).
    const senders = routeFiles(ROOT).filter((file) => readFileSync(file, 'utf8').includes('mobilePostMenu.posts('))
    expect(senders.map((file) => relative(ROOT, file))).toEqual(['posts/route.ts'])
    const source = readFileSync(join(ROOT, 'posts/route.ts'), 'utf8')
    expect(source).toMatch(/export const POST = withMobileAuth\(verifyMobileRequest, async \(\{ user, request \}\) => \{\n  if \(await mobileBodyAction\(request, MOBILE_REPOST_BODY_MAX_BYTES\) === 'repost'\) return mobileShare\.repost\(user, request\)\n  return mobilePostMenu\.posts\(user, request\)\n\}\)/)
    // No other route reaches the post-writing code directly.
    const direct = routeFiles(ROOT).filter((file) => /mobileCreatePost\.(create|createFromBody)\(/.test(readFileSync(file, 'utf8')))
    expect(direct).toEqual([])
    const wiring = readFileSync(join(process.cwd(), 'src/features/mobile-api/production-post-menu.ts'), 'utf8')
    expect(wiring).toMatch(/createPost: \(user, body\) => mobileCreatePost\.createFromBody\(user, body\)/)
  })

  it('reposts (with the member’s thoughts) only from POST /api/mobile/v1/posts', () => {
    const senders = routeFiles(ROOT).filter((file) => readFileSync(file, 'utf8').includes('mobileShare.repost('))
    expect(senders.map((file) => relative(ROOT, file))).toEqual(['posts/route.ts'])
  })
})
