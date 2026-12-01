// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_BLOCKED_EMAIL_DOMAINS, DEFAULT_RESERVED_WORDS } from '@/features/auth/signup-rules'
import { loadSignupReview, matchSignupReview, type SignupReviewCandidate } from './signup-review'

const RULES = { blockedEmailDomains: ['duck.com', 'mailinator.com', 'privaterelay.appleid.com'], reservedWords: [...DEFAULT_RESERVED_WORDS] }

let next = 0
function candidate(fullName: string, input: { slug?: string | null; emails?: string[] } = {}): SignupReviewCandidate {
  next += 1
  return { id: `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`, fullName, slug: input.slug ?? null, isAdministrator: false, emails: input.emails ?? [] }
}

describe('sign-up review matcher (rule 8)', () => {
  it('matches reserved words in names and usernames as whole words only', () => {
    const accounts = [
      candidate('Testa Fernandes', { slug: 'testa-f' }),
      candidate('Ravi Adminson', { slug: 'ravi-adminson' }),
      candidate('QA Team'),
      candidate('Placeholder Person', { slug: 'sea-n-shore-official' }),
      candidate('Test User'),
    ]
    const { reservedName, blockedEmail } = matchSignupReview(accounts, RULES)
    expect(reservedName.map((entry) => [entry.fullName, entry.word])).toEqual([
      ['QA Team', 'qa'],
      ['Placeholder Person', 'sea n shore'],
      ['Test User', 'test'],
    ])
    expect(blockedEmail).toEqual([])
  })

  it('matches blocked email domains (and their subdomains), never Apple’s private relay', () => {
    const accounts = [
      candidate('Placeholder Duck', { emails: ['someone@duck.com'] }),
      candidate('Placeholder Sub', { emails: ['regular@example.org', 'x@inbox.mailinator.com'] }),
      candidate('Placeholder Apple', { emails: ['abc123@privaterelay.appleid.com'] }),
      candidate('Placeholder Regular', { emails: ['someone@example.org'] }),
    ]
    const { blockedEmail } = matchSignupReview(accounts, RULES)
    expect(blockedEmail.map((entry) => entry.fullName)).toEqual(['Placeholder Duck', 'Placeholder Sub'])
    expect(matchSignupReview(accounts.slice(2, 3), { blockedEmailDomains: [...DEFAULT_BLOCKED_EMAIL_DOMAINS, 'privaterelay.appleid.com'], reservedWords: [] }).blockedEmail).toEqual([])
  })

  it('gives the page counts, names and links only, never an email address, and says when the scan was cut short', async () => {
    const listCandidates = vi.fn(async () => ({
      truncated: true,
      candidates: [candidate('Official Seller', { emails: ['seller@duck.com'] }), candidate('Placeholder Fine', { emails: ['fine@example.org'] })],
    }))
    const result = await loadSignupReview('admin-id', RULES, { listCandidates })
    expect(listCandidates).toHaveBeenCalledWith('admin-id')
    expect(result).toMatchObject({ scanned: 2, truncated: true })
    expect(result.blockedEmail).toHaveLength(1)
    expect(result.reservedName).toEqual([expect.objectContaining({ fullName: 'Official Seller', word: 'official' })])
    expect(JSON.stringify(result)).not.toContain('@')
  })
})
