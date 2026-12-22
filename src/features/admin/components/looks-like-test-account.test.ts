import { describe, expect, it } from 'vitest'
import { looksLikeTestAccount } from './admin-ui'

/**
 * The admin lists' test-account marker: a guess from the name, email or address, plus accounts an administrator
 * switched to "Test / tutorial account" (migration 0125). It only labels admin lists; it hides no one.
 */
describe('looksLikeTestAccount', () => {
  it('keeps marking automated-test records', () => {
    expect(looksLikeTestAccount({ fullName: 'E2E Placeholder' })).toBe(true)
    expect(looksLikeTestAccount({ fullName: 'Placeholder', email: 'someone@EXAMPLE.com' })).toBe(true)
    expect(looksLikeTestAccount({ fullName: 'Placeholder', slug: 'e2e-placeholder' })).toBe(true)
  })

  it('marks names containing "(Tutorial)" or "(Test)", in any case and anywhere in the name', () => {
    expect(looksLikeTestAccount({ fullName: 'Placeholder Captain (Tutorial)' })).toBe(true)
    expect(looksLikeTestAccount({ fullName: 'Placeholder (tutorial) Cadet' })).toBe(true)
    expect(looksLikeTestAccount({ fullName: 'Placeholder Officer (TEST)' })).toBe(true)
    expect(looksLikeTestAccount({ fullName: '(Test) Placeholder' })).toBe(true)
  })

  it('marks an account switched to test / tutorial whatever its name', () => {
    expect(looksLikeTestAccount({ fullName: 'Placeholder Mariner', isTestAccount: true })).toBe(true)
    expect(looksLikeTestAccount({ fullName: 'Placeholder Mariner', isTestAccount: false })).toBe(false)
  })

  it('does not mark ordinary names that merely contain the words', () => {
    expect(looksLikeTestAccount({ fullName: 'Placeholder Tutorial Officer' })).toBe(false)
    expect(looksLikeTestAccount({ fullName: 'Placeholder Testa' })).toBe(false)
    expect(looksLikeTestAccount({ fullName: 'Placeholder (Testing)' })).toBe(false)
    expect(looksLikeTestAccount({ fullName: 'Placeholder Mariner', email: 'someone@example.org', slug: 'placeholder-mariner' })).toBe(false)
    expect(looksLikeTestAccount({})).toBe(false)
  })
})
