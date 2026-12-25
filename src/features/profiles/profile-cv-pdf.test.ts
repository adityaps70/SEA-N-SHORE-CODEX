import { inflateSync } from 'node:zlib'
import { PDFDocument, StandardFonts, type PDFFont } from 'pdf-lib'
import { beforeAll, describe, expect, it } from 'vitest'
import type { ProfilePortfolio } from './profile-portfolio-types'
import { buildProfileCvPdf, maritimeSnapshot, safePdfText, wrapText } from './profile-cv-pdf'
import type { PublicProfile } from './types'

const profile = {
  fullName: 'Placeholder Member', headline: 'Chief Officer', location: 'Kochi, India', currentCompany: null,
  summary: null, persona: 'seafarer', profileType: 'seafarer', rank: 'Chief Officer', sailingExperienceYears: 9,
  currentVessel: 'MT Example', vesselTypes: ['Oil tanker'], tradingAreas: ['Worldwide'], shoreCareerPreference: false,
  skills: [],
} as unknown as PublicProfile

const seaJob = {
  title: 'Second Officer', organization: 'Example Lines', vessel: 'MV Placeholder', vesselType: 'Bulk carrier', location: null,
  startedOn: '2020-01-01', endedOn: '2021-01-01', isCurrent: false, description: null,
  cargoExperience: [], engineExperience: [], tradingAreas: [],
}
const portfolio = { experiences: [seaJob], credentials: [] } as unknown as ProfilePortfolio

/** The text a PDF draws: inflate each content stream and decode its hex strings (the standard font's `<…> Tj`). */
async function pdfText(bytes: Uint8Array) {
  const raw = Buffer.from(bytes).toString('latin1')
  const lines: string[] = []
  for (const match of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let content: string
    try {
      content = inflateSync(Buffer.from(match[1]!, 'latin1')).toString('latin1')
    } catch {
      content = match[1]!
    }
    for (const text of content.matchAll(/<([0-9A-Fa-f]*)> Tj/g)) lines.push(Buffer.from(text[1]!, 'hex').toString('latin1'))
  }
  return lines
}

describe('the CV PDF (website Download CV and the app’s GET /profile/cv)', () => {
  let font: PDFFont
  beforeAll(async () => {
    font = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica)
  })

  it('keeps an About text’s paragraphs as new lines, with no "?" for the line breaks', async () => {
    const about = 'First paragraph about my work at sea.\n\nSecond paragraph,\r\nwith its own line.\n\n\n\nThird.\n'
    expect(wrapText(about, font, 10, 500)).toEqual([
      'First paragraph about my work at sea.', '', 'Second paragraph,', 'with its own line.', '', 'Third.',
    ])
    const text = await pdfText(await buildProfileCvPdf({ profile: { ...profile, summary: about }, portfolio, publicProfileUrl: 'https://seanshore.example/people/placeholder' }))
    expect(text).toEqual(expect.arrayContaining(['First paragraph about my work at sea.', 'Second paragraph,', 'with its own line.', 'Third.']))
    expect(text.join('\n')).not.toContain('?')
  })

  it('still wraps long lines inside a paragraph', () => {
    const lines = wrapText(`${'word '.repeat(40)}\nshort`, font, 10, 100)
    expect(lines.length).toBeGreaterThan(3)
    expect(lines[lines.length - 1]).toBe('short')
    expect(lines.every((line) => font.widthOfTextAtSize(line, 10) <= 100)).toBe(true)
  })

  it('writes the rupee sign as "Rs." and leaves emojis out, never a "?"', () => {
    expect(safePdfText('Salary ₹50,000 a month')).toBe('Salary Rs. 50,000 a month')
    expect(safePdfText('₹ 1,20,000')).toBe('Rs. 1,20,000')
    expect(safePdfText('Proud mariner 🚢⚓️ 👍🏽 🇮🇳 👨‍👩‍👧')).toBe('Proud mariner    ')
    expect(wrapText('Proud mariner 🚢 at sea ✅', font, 10, 500)).toEqual(['Proud mariner at sea'])
  })

  it('still marks other characters the font can’t draw, as before, and keeps the old replacements', () => {
    expect(safePdfText('Ελλάδα')).toBe('??????')
    expect(safePdfText('“Café” – it’s')).toBe('"Café" - it\'s')
  })

  it('shows the Maritime snapshot on a Seafarer profile', async () => {
    expect(maritimeSnapshot(profile)).toEqual(['Rank: Chief Officer', 'Sea service: 9 years', 'Current vessel: MT Example', 'Vessel types: Oil tanker', 'Trading areas: Worldwide'])
    expect(maritimeSnapshot({ ...profile, persona: null, profileType: 'seafarer' } as PublicProfile)).toHaveLength(5)
    const text = await pdfText(await buildProfileCvPdf({ profile, portfolio, publicProfileUrl: 'https://seanshore.example/people/placeholder' }))
    expect(text).toContain('MARITIME SNAPSHOT')
    expect(text).toContain('Rank: Chief Officer')
  })

  it('leaves it out on other profiles, as the profile page does; past sea jobs still show under Career experience', async () => {
    for (const other of [
      { ...profile, persona: 'shore_professional' },
      { ...profile, persona: 'student_cadet' },
      { ...profile, persona: null, profileType: 'trainer' },
    ] as PublicProfile[]) {
      expect(maritimeSnapshot(other)).toEqual([])
      const text = await pdfText(await buildProfileCvPdf({ profile: other, portfolio, publicProfileUrl: 'https://seanshore.example/people/placeholder' }))
      expect(text).not.toContain('MARITIME SNAPSHOT')
      expect(text).not.toContain('Rank: Chief Officer')
      expect(text).toContain('CAREER EXPERIENCE')
      expect(text).toContain('Second Officer')
      expect(text.some((line) => line.includes('MV Placeholder') && line.includes('Bulk carrier'))).toBe(true)
    }
  })
})
