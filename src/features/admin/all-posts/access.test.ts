import { describe, expect, it } from 'vitest'
import { ALL_POSTS_COUNTRY_SECTION, decideAllPostsAccess } from './access'

/**
 * Admin › All posts access, decided in one place. This release: platform administrators only. The "with the country
 * rule" cases run the same function with the section a follow-up would set (option B: the existing Moderation
 * section), so switching it on is one line in access.ts plus the first test below.
 */
const ph = { kind: 'country' as const, countries: ['PH'] }

describe('decideAllPostsAccess', () => {
  it('this release keeps All posts for platform administrators', () => {
    expect(ALL_POSTS_COUNTRY_SECTION).toBeNull()
    expect(decideAllPostsAccess({ ...ph, permissions: { moderation: 'act', organizations: 'act' } })).toBeNull()
  })

  it('lets a platform administrator see every country and remove', () => {
    expect(decideAllPostsAccess({ kind: 'platform' })).toEqual({ canView: true, canAct: true, countries: null })
    expect(decideAllPostsAccess({ kind: 'platform' }, 'moderation')).toEqual({ canView: true, canAct: true, countries: null })
  })

  it('refuses anyone who is not an administrator', () => {
    expect(decideAllPostsAccess({ kind: 'none' })).toBeNull()
    expect(decideAllPostsAccess({ kind: 'none' }, 'moderation')).toBeNull()
  })

  describe('with the country rule (section "moderation")', () => {
    it('gives "view" its countries without removing, and "act" removing too', () => {
      expect(decideAllPostsAccess({ ...ph, permissions: { moderation: 'view' } }, 'moderation')).toEqual({ canView: true, canAct: false, countries: ['PH'] })
      expect(decideAllPostsAccess({ ...ph, permissions: { moderation: 'act' } }, 'moderation')).toEqual({ canView: true, canAct: true, countries: ['PH'] })
    })

    it('needs the section and at least one country', () => {
      expect(decideAllPostsAccess({ ...ph, permissions: { organizations: 'act', events: 'act' } }, 'moderation')).toBeNull()
      expect(decideAllPostsAccess({ kind: 'country', countries: [], permissions: { moderation: 'act' } }, 'moderation')).toBeNull()
    })

    it('returns a copy of the countries, so a caller cannot change the admin’s list', () => {
      const countries = ['PH', 'SG']
      const access = decideAllPostsAccess({ kind: 'country', countries, permissions: { moderation: 'view' } }, 'moderation')
      access?.countries?.push('IN')
      expect(countries).toEqual(['PH', 'SG'])
    })
  })
})
