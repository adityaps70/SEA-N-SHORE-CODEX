import { describe, expect, it } from 'vitest'
import { runTaxonomyBackfill } from './backfill'

/** Bug fix 22 Dec: the sweep adds the vessel-type codes read from what employers typed; it never changes their text. */
describe('taxonomy backfill: job vessel types typed by hand', () => {
  it('adds the missing codes to jobs whose typed vessel types the exact lookup missed, and leaves the rest', async () => {
    const updates: Array<readonly unknown[]> = []
    const result = await runTaxonomyBackfill({
      batch: 10,
      query: async (text, values) => {
        if (text.includes('select j.id, j.vessel_types, j.vessel_type_codes')) {
          if (values?.[0] !== '00000000-0000-0000-0000-000000000000') return []
          return [
            { id: '00000000-0000-0000-0000-000000000001', vessel_types: ['Panamax Bulk Carrier', 'PSV DP2'], vessel_type_codes: [] },
            { id: '00000000-0000-0000-0000-000000000002', vessel_types: ['Bulk Carrier'], vessel_type_codes: ['bulk_carrier'] },
            { id: '00000000-0000-0000-0000-000000000003', vessel_types: ['Something unknown'], vessel_type_codes: [] },
          ]
        }
        if (text.includes('update public.jobs set vessel_type_codes = $2::text[]')) {
          updates.push(values ?? [])
          return []
        }
        return []
      },
    })
    expect(updates).toEqual([['00000000-0000-0000-0000-000000000001', ['bulk_carrier', 'psv']]])
    expect(result.job_vessel_text).toEqual({ scanned: 3, mapped: 1 })
  })
})
