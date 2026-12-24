import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { MentionCandidate } from '@/features/feed/mention-candidates'
import { createMobileMentions } from './mentions'

const member: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'member@example.org' }
const candidates: MentionCandidate[] = [
  { kind: 'member', id: 'p1', slug: 'placeholder-member', fullName: 'Placeholder Member', avatarUrl: 'https://cdn.example/a.webp', headline: 'Master Mariner', rank: 'Captain', currentCompany: 'Placeholder Lines' },
  { kind: 'organization', id: 'o1', slug: 'harbour', name: 'Harbour Co', logoUrl: '/api/company-logo/o1?v=1', subtitle: 'Ship manager · Chennai' },
]

describe('GET /mentions', () => {
  it('lists the website’s mention candidates for the member: members, then organization pages', async () => {
    const search = vi.fn(async () => candidates)
    const searchFor = vi.fn(() => search)
    const api = createMobileMentions({ searchFor })
    const response = await api.search(member, new Request('https://seanshore.example/api/mobile/v1/mentions?q=har'))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toEqual({
      members: [{ id: 'p1', slug: 'placeholder-member', fullName: 'Placeholder Member', avatarUrl: 'https://cdn.example/a.webp', headline: 'Master Mariner', rank: 'Captain', currentOrganization: 'Placeholder Lines' }],
      organizations: [{ id: 'o1', slug: 'harbour', name: 'Harbour Co', logoUrl: '/api/company-logo/o1?v=1', subtitle: 'Ship manager · Chennai' }],
    })
    expect(searchFor).toHaveBeenCalledWith(member)
    expect(search).toHaveBeenCalledWith('har')
  })

  it('searches with no text (the website lists members only), and never sends more than the website reads', async () => {
    const search = vi.fn(async () => [] as MentionCandidate[])
    const api = createMobileMentions({ searchFor: () => search })
    expect(await (await api.search(member, new Request('https://seanshore.example/api/mobile/v1/mentions'))).json()).toEqual({ members: [], organizations: [] })
    expect(search).toHaveBeenLastCalledWith('')
    await api.search(member, new Request(`https://seanshore.example/api/mobile/v1/mentions?q=${'x'.repeat(500)}`))
    expect(search).toHaveBeenLastCalledWith('x'.repeat(200))
  })
})
