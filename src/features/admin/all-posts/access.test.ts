import { describe, expect, it } from 'vitest'
import { ALL_POSTS_COUNTRY_SECTION, decideAllPostsAccess } from './access'

/**
 * Admin › All posts access, decided in one place: platform administrators, and country admins through the existing
 * Moderation section (owner, 16 Dec: no migration). The "with the country rule" cases pass the section explicitly.
 */
const ph = { kind: 'country' as const, countries: ['PH'] }

describe('decideAllPostsAccess', () => {
  it('opens All posts to country admins through the Moderation section', () => {
    expect(ALL_POSTS_COUNTRY_SECTION).toBe('moderation')
    expect(decideAllPostsAccess({ ...ph, permissions: { moderation: 'view' } })).toEqual({ canView: true, canAct: false, countries: ['PH'] })
    expect(decideAllPostsAccess({ ...ph, permissions: { moderation: 'act', organizations: 'act' } })).toEqual({ canView: true, canAct: true, countries: ['PH'] })
    // Other sections alone open nothing here.
    expect(decideAllPostsAccess({ ...ph, permissions: { organizations: 'act', events: 'act', communities: 'act' } })).toBeNull()
  })

  it('a section of null still keeps it for platform administrators', () => {
    expect(decideAllPostsAccess({ ...ph, permissions: { moderation: 'act' } }, null)).toBeNull()
    expect(decideAllPostsAccess({ kind: 'platform' }, null)).toEqual({ canView: true, canAct: true, countries: null })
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
