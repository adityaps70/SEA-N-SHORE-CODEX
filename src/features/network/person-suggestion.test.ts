import { describe, expect, it } from 'vitest'
import { isPersonSuggestion } from './person-suggestion'

describe('isPersonSuggestion (shared by the website’s suggestion rows and the app’s Discover list)', () => {
  it('keeps people and drops organisation pages', () => {
    expect(isPersonSuggestion({ identityRoot: 'person', profileType: 'seafarer' } as never)).toBe(true)
    expect(isPersonSuggestion({ identityRoot: null, profileType: 'shore_professional' } as never)).toBe(true)
    expect(isPersonSuggestion({ identityRoot: 'organisation', profileType: 'seafarer' } as never)).toBe(false)
    expect(isPersonSuggestion({ identityRoot: 'person', profileType: 'company' } as never)).toBe(false)
  })
})
