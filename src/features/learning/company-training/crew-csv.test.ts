import { describe, expect, it } from 'vitest'
import { checkCrewCsvRows, crewCsvRowErrorMessage, crewCsvSendResult, parseCrewCsv, CREW_CSV_MAX_ROWS } from './crew-csv'
import { crewRefusalMessage } from './crew-rules'

/** Private training, part 3b: the staff CSV parser, the row checks and the words after sending. Placeholder data. */

const none = { staff: new Set<string>(), invited: new Set<string>() }

function rows(count: number, header = false) {
  const lines = Array.from({ length: count }, (_, index) => `crew-${String(index + 1).padStart(3, '0')}@example.test,Rank ${index + 1},MV Placeholder`)
  return [header ? 'email,rank,vessel' : null, ...lines].filter((line) => line !== null).join('\n')
}

describe('staff CSV parser', () => {
  it('reads email, rank and vessel in that order when there is no header', () => {
    const parsed = parseCrewCsv('Crew-001@Example.test, Second Officer ,MT Placeholder Star\r\ncrew-002@example.test,,\n')
    expect(parsed).toEqual({
      ok: true,
      header: false,
      records: [
        { row: 1, email: 'crew-001@example.test', rank: 'Second Officer', vessel: 'MT Placeholder Star' },
        { row: 2, email: 'crew-002@example.test', rank: null, vessel: null },
      ],
    })
  })

  it('recognises a header row in any order and letter case, and numbers rows as a spreadsheet does', () => {
    const parsed = parseCrewCsv('Vessel,EMAIL,Rank,Notes\nMV Placeholder,crew-001@example.test,Master,ignored\n')
    expect(parsed).toEqual({ ok: true, header: true, records: [{ row: 2, email: 'crew-001@example.test', rank: 'Master', vessel: 'MV Placeholder' }] })
    const onlyEmail = parseCrewCsv('E-mail Address\ncrew-001@example.test\n')
    expect(onlyEmail).toMatchObject({ ok: true, records: [{ email: 'crew-001@example.test', rank: null, vessel: null }] })
  })

  it('keeps commas and quotes inside quoted fields, and ignores blank lines and a byte-order mark', () => {
    const parsed = parseCrewCsv('\uFEFFemail,rank,vessel\n\n"crew-001@example.test","Officer, Deck","MT ""Placeholder"", Star"\n  \n')
    expect(parsed).toEqual({ ok: true, header: true, records: [{ row: 2, email: 'crew-001@example.test', rank: 'Officer, Deck', vessel: 'MT "Placeholder", Star' }] })
  })

  it('refuses an empty file, a header without people, a header without an email column and more than 500 rows', () => {
    expect(parseCrewCsv('  \n\n')).toEqual({ ok: false, error: expect.stringContaining('no rows') })
    expect(parseCrewCsv('email,rank,vessel\n')).toEqual({ ok: false, error: expect.stringContaining('no people') })
    expect(parseCrewCsv('rank,vessel\nMaster,MV Placeholder\n')).toEqual({ ok: false, error: expect.stringContaining('needs an email column') })
    expect(parseCrewCsv(rows(CREW_CSV_MAX_ROWS, true))).toMatchObject({ ok: true, records: { length: 500 } })
    expect(parseCrewCsv(rows(CREW_CSV_MAX_ROWS + 1, true))).toEqual({ ok: false, error: 'This file has 501 rows. Add up to 500 people at a time: split the file and import the rest separately.' })
    expect(parseCrewCsv('x'.repeat(300_001))).toEqual({ ok: false, error: expect.stringContaining('too large') })
  })
})

describe('staff CSV row checks', () => {
  it('marks each row OK or with one plain error', () => {
    const parsed = parseCrewCsv([
      'email,rank,vessel',
      'crew-001@example.test,Master,MV Placeholder',
      'not-an-email,Master,MV Placeholder',
      'CREW-001@example.test,Bosun,MV Placeholder',
      'crew-002@example.test,Bosun,MV Placeholder',
      'crew-003@example.test,Bosun,MV Placeholder',
      `crew-004@example.test,${'r'.repeat(81)},MV Placeholder`,
      `crew-005@example.test,Bosun,${'v'.repeat(81)}`,
      `crew-006@example.test,${'r'.repeat(80)},${'v'.repeat(80)}`,
      ',Bosun,',
    ].join('\n'))
    if (!parsed.ok) throw new Error(parsed.error)
    const checked = checkCrewCsvRows(parsed.records, { staff: new Set(['crew-002@example.test']), invited: new Set(['crew-003@example.test']) })
    expect(checked.map((row) => [row.row, row.error])).toEqual([
      [2, null],
      [3, 'invalid_email'],
      [4, 'duplicate_in_file'],
      [5, 'already_staff'],
      [6, 'already_invited'],
      [7, 'rank_too_long'],
      [8, 'vessel_too_long'],
      [9, null],
      [10, 'invalid_email'],
    ])
    expect(checked.map(crewCsvRowErrorMessage)).toEqual([
      null,
      'Not a valid email address',
      'Same email as row 2 in this file',
      'Already on your staff list',
      'Already invited and waiting for an answer',
      'Rank is longer than 80 characters',
      'Vessel is longer than 80 characters',
      null,
      'Not a valid email address',
    ])
  })

  it('passes a clean file through unchanged', () => {
    const parsed = parseCrewCsv(rows(120))
    if (!parsed.ok) throw new Error(parsed.error)
    expect(checkCrewCsvRows(parsed.records, none).every((row) => row.error === null)).toBe(true)
  })
})

describe('staff CSV send result and limit messages', () => {
  const base = { invited: 0, alreadyInCrew: 0, alreadyInvited: 0, batches: 0, left: 0, stoppedBy: null, limit: null } as const

  it('says how many were sent, how many are left and which limit stopped it', () => {
    expect(crewCsvSendResult({ ...base, invited: 120, batches: 3 }, 0)).toEqual({ ok: true, message: 'Sent 120 invitations. Each person gets an email to accept.' })
    expect(crewCsvSendResult({ ...base, invited: 300, batches: 6, left: 20, stoppedBy: 'daily_limit', limit: 300 }, 2)).toEqual({
      ok: true,
      message: 'Sent 300 invitations. Each person gets an email to accept. 20 people are left to invite. Your organization can send 300 invitations in 24 hours. Import the same file again tomorrow: people already invited are skipped. 2 rows were skipped because of a problem.',
    })
    expect(crewCsvSendResult({ ...base, left: 1, stoppedBy: 'staff_limit', limit: 25, alreadyInvited: 1 }, 0)).toEqual({
      ok: false,
      error: 'No invitations were sent. 1 person is left to invite. Your staff limit is 25. Remove people or ask Sea N Shore to raise it. 1 person was already on your staff list or invited.',
    })
  })

  it('names the organization’s own limits in refusals', () => {
    expect(crewRefusalMessage('invite_staff_limit', 40)).toBe('Your staff limit is 40. Remove people or ask Sea N Shore to raise it.')
    expect(crewRefusalMessage('invite_daily_limit', 500)).toContain('can send 500 invitations in 24 hours')
    expect(crewRefusalMessage('invite_daily_limit')).toContain('can send 300 invitations in 24 hours')
  })
})
