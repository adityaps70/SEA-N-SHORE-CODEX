import { describe, expect, it } from 'vitest'
import { VESSEL_TYPES } from '@/features/jobs/catalog'
import {
  VESSEL_FILTER_CODES,
  matchVesselTypes,
  vesselFilterCodes,
  CERTIFICATE_TYPE_SEEDS,
  MARITIME_RANKS,
  VESSEL_TYPE_SEEDS,
  certificateTypeForText,
  matchCertificateType,
  matchRank,
  matchVesselType,
  rankDepartmentGroup,
  rankDistance,
  vesselGroupOf,
  vesselTypeCodes,
} from './maritime-taxonomy'

describe('maritime taxonomy', () => {
  it('covers the ranks the owner listed, by synonym, case, dot and space insensitive', () => {
    const cases: Array<[string, string]> = [
      ['Master', 'master'], ['C/O', 'chief_officer'], ['Chief Mate', 'chief_officer'], ['2/O', 'second_officer'],
      ['second officer', 'second_officer'], ['2nd Mate', 'second_officer'], ['3rd Officer', 'third_officer'],
      ['Junior Officer', 'junior_deck_officer'], ['Deck Cadet', 'deck_cadet'], ['Bosun', 'bosun'], ['AB', 'able_seaman'],
      ['OS', 'ordinary_seaman'], ['Pumpman', 'pumpman'], ['C/E', 'chief_engineer'], ['2nd Engineer', 'second_engineer'],
      ['3rd engineer', 'third_engineer'], ['4th Engineer', 'fourth_engineer'], ['Junior Engineer', 'junior_engineer'],
      ['TME', 'engine_cadet'], ['ETO', 'eto'], ['Electrical Officer', 'electrical_officer'], ['Electro Technical Rating', 'electrician'],
      ['Fitter', 'fitter'], ['Motorman', 'motorman'], ['Oiler', 'oiler'], ['Wiper', 'wiper'], ['Chief Cook', 'chief_cook'],
      ['Cook', 'cook'], ['Messman', 'messman'], ['Steward', 'steward'], ['Technical Superintendent', 'technical_superintendent'],
      ['Marine Manager', 'marine_superintendent'], ['Crewing Manager', 'crewing_manager'], ['Port Captain', 'port_captain'],
      ['DPA', 'dpa'], ['CSO', 'cso'], ['Marine Surveyor', 'marine_surveyor'], ['Vetting Inspector', 'vetting_manager'],
      ['Ship Broker', 'chartering_manager'], ['Operations Manager', 'operations_manager'], ['Shipping Agent', 'shipping_agent'],
      ['Lecturer', 'senior_faculty'],
    ]
    for (const [text, code] of cases) expect([text, matchRank(text)]).toEqual([text, code])
  })

  it('groups ranks by department and measures ladder steps without direction', () => {
    expect(rankDepartmentGroup('second_officer')).toBe('deck')
    expect(rankDepartmentGroup('third_engineer')).toBe('engine')
    expect(rankDepartmentGroup('eto')).toBe('electrical')
    expect(rankDepartmentGroup('chief_cook')).toBe('catering')
    expect(rankDepartmentGroup('crewing_manager')).toBe('shore')
    expect(rankDistance('second_officer', 'chief_officer')).toBe(1)
    expect(rankDistance('chief_officer', 'second_officer')).toBe(1)
    expect(rankDistance('master', 'third_officer')).toBe(3)
    expect(rankDistance('second_officer', 'second_engineer')).toBeNull()
    expect(rankDistance('second_officer', 'unknown')).toBeNull()
    // Round H: the ranks added in 0089.
    expect(rankDepartmentGroup('mooring_master')).toBe('deck')
    expect(rankDepartmentGroup('ship_chandler')).toBe('shore')
    expect(matchRank('Ship Chandler')).toBe('ship_chandler')
    expect(matchRank('ops coordinator')).toBe('operations_coordinator')
    // Marine Manager stays a synonym of Marine Superintendent, not a rank of its own.
    expect(MARITIME_RANKS.some((rank) => rank.code === 'marine_manager')).toBe(false)
  })

  it('maps vessel types and certificates from free text', () => {
    expect(matchVesselType('VLCC')).toBe('crude_tanker')
    expect(matchVesselType('lng')).toBe('lng_carrier')
    expect(matchVesselType('Ro-Ro')).toBe('ro_ro')
    expect(matchVesselType('Containership')).toBe('container')
    expect(matchVesselType('Spaceship')).toBeNull()
    expect(vesselGroupOf('lpg_carrier')).toBe('gas')
    expect(vesselTypeCodes(['Oil Tanker', 'oil tanker', 'AHTS', 'Unknown'])).toEqual(['oil_tanker', 'ahts'])
    expect(matchCertificateType('Advanced Fire-Fighting')).toBe('aff')
    expect(matchCertificateType('GMDSS GOC')).toBe('gmdss')
    expect(matchCertificateType('MEO Class 1')).toBe('coc_chief_engineer')
    expect(matchCertificateType('Medical Certificate')).toBe('medical_fitness')
  })

  it('has unique codes and no term that maps to two codes', () => {
    for (const list of [MARITIME_RANKS, VESSEL_TYPE_SEEDS, CERTIFICATE_TYPE_SEEDS]) {
      const codes = list.map((entry) => entry.code)
      expect(new Set(codes).size).toBe(codes.length)
    }
    for (const certificate of CERTIFICATE_TYPE_SEEDS) {
      if (certificate.cocRankCode) expect(MARITIME_RANKS.some((rank) => rank.code === certificate.cocRankCode)).toBe(true)
    }
  })

  it('reads a COC named by its grade rank in any word order, for matching only (bug fix, Dec)', () => {
    const cases: Array<[string, string | null]> = [
      ['COC Second Officer', 'coc_oow_deck'],
      ['Second Officer COC', 'coc_oow_deck'],
      ['CoC - 2nd Mate', 'coc_oow_deck'],
      ['coc: third officer', 'coc_oow_deck'],
      ['Certificate of Competency (Chief Officer)', 'coc_chief_mate'],
      ['Chief Officer COC', 'coc_chief_mate'],
      ['Licence as Master', 'coc_master'],
      ['COC Third Engineer', 'coc_oow_engine'],
      ['Second Engineer Licence', 'coc_second_engineer'],
      ['COC Class 3 Deck', 'coc_oow_deck'],
      // Unchanged: names the lookup already knows.
      ['Master COC', 'coc_master'],
      ['COC', 'coc'],
      ['Advanced Fire Fighting', 'aff'],
      // No COC word, no rank, a rank with no COC grade, or another certificate kind: nothing is guessed.
      ['Second Officer', null],
      ['COC Spaceship Pilot', null],
      ['COC Deck Cadet', null],
      ['GMDSS Licence', null],
    ]
    for (const [text, code] of cases) expect([text, certificateTypeForText(text)]).toEqual([text, code])
    // The stored codes stay the SQL lookup's (taxonomy_code), which does not know these word orders.
    expect(matchCertificateType('COC Second Officer')).toBeNull()
  })
})

describe('vessel types typed by hand (bug fix 22 Dec: the Jobs vessel filter found none of them)', () => {
  it('reads the standard vessel types out of typed text, exact names first', () => {
    const cases: Array<[string, string[]]> = [
      ['Panamax Bulk Carrier', ['bulk_carrier']],
      ['PSV DP2', ['psv']],
      ['Platform Supply Vessel (DP2)', ['psv']],
      ['Oil/Chemical Tanker', ['chemical_tanker']],
      ['Product/Chemical Tanker', ['chemical_tanker', 'product_tanker']],
      ['LNG / LPG Carrier', ['lng_carrier', 'lpg_carrier']],
      ['Container Feeder', ['container']],
      ['VLCC Crude Oil Tanker', ['crude_tanker']],
      ['Bulk Carrier', ['bulk_carrier']],
      ['Anything else', []],
      ['', []],
    ]
    for (const [text, codes] of cases) expect([text, matchVesselTypes(text)]).toEqual([text, codes])
    expect(vesselTypeCodes(['Panamax Bulk Carrier', 'Supramax', 'PSV DP2'])).toEqual(['bulk_carrier', 'psv'])
  })

  it('gives every Jobs filter choice its codes, and each code is a known vessel type', () => {
    expect(Object.keys(VESSEL_FILTER_CODES).sort()).toEqual([...VESSEL_TYPES].sort())
    const known = new Set(VESSEL_TYPE_SEEDS.map((entry) => entry.code))
    for (const codes of Object.values(VESSEL_FILTER_CODES)) for (const code of codes) expect(known.has(code), code).toBe(true)
    // Each choice covers what its own name reads as, so the filter and Maritime Match agree on the standard names.
    for (const name of VESSEL_TYPES) for (const code of matchVesselTypes(name)) expect(VESSEL_FILTER_CODES[name], name).toContain(code)
    expect(vesselFilterCodes(['Bulk Carrier', 'PSV'])).toEqual(['bulk_carrier', 'psv'])
    expect(vesselFilterCodes(['Panamax'])).toEqual(['bulk_carrier'])
  })
})
