import { describe, expect, it, vi } from 'vitest'
import { headlineFollowingRank, type RankHeadlineState } from './headline-follows-rank'
import { createOnboardingRepository } from './onboarding-repository'
import { createProfileEditService } from './profile-edit-service'
import { createProfileInlineEditService } from './profile-inline-edit-service'
import type { OnboardingInput } from './schemas'

const profileId = '11111111-1111-4111-8111-111111111111'

function state(overrides: Partial<RankHeadlineState> = {}): RankHeadlineState {
  return {
    headline: 'Chief Officer',
    persona: 'seafarer',
    specialization: null,
    roleKey: 'chief_officer',
    roleOtherText: null,
    occupationText: null,
    cadetStageKey: null,
    rankText: 'Chief Officer',
    ...overrides,
  }
}

describe('headline set from the rank (owner 26 Dec): the rule', () => {
  it('follows a changed rank when the headline is exactly the old rank as shown', () => {
    expect(headlineFollowingRank(state(), state({ roleKey: 'master', rankText: 'Master / Captain' }))).toBe('Master / Captain')
  })

  it('follows a changed rank when the headline is exactly the saved rank text (a rank typed before the pickers)', () => {
    const before = state({ headline: 'C/O', rankText: 'C/O' })
    expect(headlineFollowingRank(before, state({ headline: 'C/O', roleKey: 'second_officer', rankText: 'Second Officer' }))).toBe('Second Officer')
    const legacy = state({ headline: 'Bosun', roleKey: null, rankText: 'Bosun' })
    expect(headlineFollowingRank(legacy, state({ headline: 'Bosun', roleKey: null, rankText: 'Chief Cook' }))).toBe('Chief Cook')
  })

  it('on removal, becomes what onboarding gives that profile type without a rank', () => {
    const family = { persona: 'seafarer_family' as const, roleKey: null, rankText: 'Second Officer', headline: 'Second Officer' }
    expect(headlineFollowingRank(state(family), state({ ...family, rankText: null }))).toBe('Seafarer Family')
    expect(headlineFollowingRank(state(family), state({ ...family, rankText: null, occupationText: 'Teacher' }))).toBe('Teacher')
    const shore = { persona: 'shore_professional' as const, rankText: null, headline: 'Chief Officer' }
    expect(headlineFollowingRank(state(shore), state({ ...shore, roleKey: null }))).toBe('Shore Professional')
    const trainer = { persona: 'trainer_instructor' as const, rankText: null, headline: 'Chief Officer', specialization: 'ECDIS and BRM courses' }
    expect(headlineFollowingRank(state(trainer), state({ ...trainer, roleKey: null }))).toBe('ECDIS and BRM courses')
  })

  it('never changes a headline the member wrote, on a change or a removal', () => {
    const own = state({ headline: 'Chief Officer on LNG carriers' })
    expect(headlineFollowingRank(own, state({ headline: own.headline, roleKey: 'master', rankText: 'Master / Captain' }))).toBeNull()
    const family = { persona: 'seafarer_family' as const, roleKey: null, headline: 'Proud wife of a Second Officer' }
    expect(headlineFollowingRank(state({ ...family, rankText: 'Second Officer' }), state({ ...family, rankText: null }))).toBeNull()
    // Not a near match: case, prefix and containment never count.
    for (const headline of ['chief officer', 'Chief Officer |', 'Chief', 'Ex Chief Officer']) {
      expect(headlineFollowingRank(state({ headline }), state({ headline, roleKey: 'master', rankText: 'Master / Captain' }))).toBeNull()
    }
  })

  it('keeps a headline the member changed in the same save, and does nothing when the shown rank stays', () => {
    expect(headlineFollowingRank(state(), state({ headline: 'Looking for a Master post', roleKey: 'master', rankText: 'Master / Captain' }))).toBeNull()
    expect(headlineFollowingRank(state(), state({ rankText: 'C/O' }))).toBeNull()
    expect(headlineFollowingRank(state({ headline: null }), state({ headline: null, roleKey: 'master' }))).toBeNull()
  })

  it('leaves a profile from before profile types as it is when its rank is removed (it never had a generated headline)', () => {
    const legacy = { persona: null, roleKey: null, headline: 'Bosun' }
    expect(headlineFollowingRank(state({ ...legacy, rankText: 'Bosun' }), state({ ...legacy, rankText: null }))).toBeNull()
  })
})

type Row = {
  headline: string | null
  persona: string | null
  specialization: string | null
  role_key: string | null
  role_other_text: string | null
  occupation_text: string | null
  cadet_stage_key: string | null
  rank: string | null
}

/** A one-member database: the profile row and its maritime rank, as the save statements change them. */
function memberDatabase(row: Partial<Row>) {
  const data: Row = {
    headline: null, persona: 'seafarer', specialization: null, role_key: null, role_other_text: null,
    occupation_text: null, cadet_stage_key: null, rank: null, ...row,
  }
  const statements: Array<{ text: string; values: readonly unknown[] }> = []
  async function run(text: string, values: readonly unknown[] = []) {
    statements.push({ text, values })
    if (/left join public\.maritime_profiles mp/.test(text)) return [{ ...data }]
    if (/headline is not distinct from \$3/.test(text)) {
      if (data.headline === values[2]) data.headline = values[1] as string
      return []
    }
    if (/set role_department_key/.test(text)) {
      data.role_key = values[2] as string | null
      data.role_other_text = values[3] as string | null
      data.cadet_stage_key = values[4] as string | null
      data.occupation_text = values[8] as string | null
      return []
    }
    if (/insert into public\.maritime_profiles \(\s*user_id, rank,/.test(text)) {
      data.rank = values[1] as string | null
      return []
    }
    if (/update public\.maritime_profiles set rank/.test(text)) {
      data.rank = values[1] as string | null
      return []
    }
    if (/set full_name/.test(text)) {
      data.headline = values[4] as string // headline = $5 in the header pencil and the Edit profile page
      return [{ id: profileId }]
    }
    if (/for update/.test(text)) return [{ slug: 'a-member', username_change_count: 0, username_auto_generated: false }]
    if (/returning id/.test(text)) return [{ id: profileId }]
    return []
  }
  const client = { query: vi.fn(async (text: string, values?: readonly unknown[]) => ({ rows: await run(text, values) })) }
  return { data, statements, client, run }
}

function inlineService(database: ReturnType<typeof memberDatabase>) {
  return createProfileInlineEditService({ withTransaction: (async (fn: (c: never) => Promise<unknown>) => fn(database.client as never)) as never })
}

const professional = {
  currentVessel: undefined, sailingExperienceYears: undefined, vesselTypes: [], tradingAreas: [], shoreCareerPreference: false,
  availableFrom: undefined,
}
const role = (roleKey: string | null, roleDepartmentKey: string | null) => ({
  roleDepartmentKey, roleKey, roleOtherText: null, cadetStageKey: null, cadetCourseKey: null, targetDepartmentKey: null,
  targetRoleKey: null, occupationText: null,
})

describe('headline set from the rank: the website’s and the app’s saves (one transaction)', () => {
  it('Maritime experience: a rank change updates the generated headline, after the rank is written', async () => {
    const database = memberDatabase({ headline: 'Chief Officer', role_key: 'chief_officer', rank: 'Chief Officer' })
    await inlineService(database).updateProfessional(profileId, { ...professional, rank: 'Master / Captain' } as never, role('master', 'deck_officers'))
    expect(database.data.headline).toBe('Master / Captain')
    const last = database.statements.at(-1)!
    expect(last.text).toMatch(/headline is not distinct from \$3/)
    expect(last.values).toEqual([profileId, 'Master / Captain', 'Chief Officer'])
    expect(database.statements[0]!.text).toMatch(/for update of p/)
  })

  it('Maritime experience: a headline the member wrote stays', async () => {
    const database = memberDatabase({ headline: 'Chief Officer, LNG carriers', role_key: 'chief_officer', rank: 'Chief Officer' })
    await inlineService(database).updateProfessional(profileId, { ...professional, rank: 'Master / Captain' } as never, role('master', 'deck_officers'))
    expect(database.data.headline).toBe('Chief Officer, LNG carriers')
    expect(database.statements.some(({ text }) => /headline is not distinct from/.test(text))).toBe(false)
  })

  it('Profile type & goals: “Remove … from next to my name” turns the generated headline into the profile type', async () => {
    const database = memberDatabase({ persona: 'maritime_enthusiast', headline: 'Second Officer', rank: 'Second Officer' })
    await inlineService(database).updateGoals(profileId, null, { rankSubmitted: true, rank: '', role: role(null, null) })
    expect(database.data.rank).toBeNull()
    expect(database.data.headline).toBe('Maritime Enthusiast')
  })

  it('Profile type & goals: removing the rank keeps a headline the member wrote', async () => {
    const database = memberDatabase({ persona: 'maritime_enthusiast', headline: 'Ship model builder', rank: 'Second Officer' })
    await inlineService(database).updateGoals(profileId, null, { rankSubmitted: true, rank: '', role: role(null, null) })
    expect(database.data.rank).toBeNull()
    expect(database.data.headline).toBe('Ship model builder')
  })

  it('Select your rank banner: a picked role replaces a headline generated from the old role', async () => {
    const database = memberDatabase({ persona: 'shore_professional', headline: 'Chief Officer', role_key: 'chief_officer' })
    await inlineService(database).updateRole(profileId, role('master', 'deck_officers'), null)
    expect(database.data.headline).toBe('Master / Captain')
  })

  it('header pencil: the headline sent in the same save wins; an unchanged generated headline follows the rank', async () => {
    const edited = memberDatabase({ persona: 'maritime_enthusiast', headline: 'Second Officer', rank: 'Second Officer' })
    const identity = { fullName: 'A Member', slug: 'a-member', contactVisibility: 'members' as const, rank: '' }
    await inlineService(edited).updateIdentity(profileId, { ...identity, headline: 'Retired Second Officer' }, true, { rankSubmitted: true })
    expect(edited.data.headline).toBe('Retired Second Officer')

    const unchanged = memberDatabase({ persona: 'maritime_enthusiast', headline: 'Second Officer', rank: 'Second Officer' })
    await inlineService(unchanged).updateIdentity(profileId, { ...identity, headline: 'Second Officer' }, true, { rankSubmitted: true })
    expect(unchanged.data.headline).toBe('Maritime Enthusiast')
  })

  it('Edit profile page: a rank change updates the generated headline; a written one stays', async () => {
    const input = (headline: string): OnboardingInput => ({
      profileType: 'maritime_professional', fullName: 'A Member', slug: 'a-member', location: undefined, headline,
      summary: 'Ten years at sea on tankers, now ashore.', contactVisibility: 'members', skills: [], rank: 'Master / Captain',
      vesselTypes: [], tradingAreas: [], shoreCareerPreference: false,
    } as OnboardingInput)
    const run = async (headline: string, submitted: string) => {
      const database = memberDatabase({ persona: 'shore_professional', headline, rank: 'Chief Officer' })
      const repository = createOnboardingRepository({ query: database.run, countrySchemaReady: async () => true })
      const service = createProfileEditService({ withTransaction: async (fn) => fn(repository) })
      await service.updateProfile(profileId, input(submitted), true, { rankSubmitted: true })
      return database.data
    }
    expect((await run('Chief Officer', 'Chief Officer')).headline).toBe('Master / Captain')
    expect((await run('Superintendent, ex Chief Officer', 'Superintendent, ex Chief Officer')).headline).toBe('Superintendent, ex Chief Officer')
  })
})
