import { execSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import * as wording from './wording'

/**
 * The owner's lines are word for word, and nothing else in the section says "invest", "investor", "guaranteed" or
 * "returns". A business's own text, and the patterns that look for these words in it, are not Sea N Shore's wording.
 */
const OWNER_LINES = [
  "This is not a public offer or an offer of shares. Figures are the business's own estimates. Any deal is made directly between you and the business. Sea N Shore is not a party to it and is not responsible for it.",
  "We checked the company's registration and documents. We have not checked the business results or the returns.",
  'This is a business opportunity, not an offer of shares or an investment.',
  'Checked by Sea N Shore',
]
const AVOIDED = /\b(?:invest\w*|guaranteed|returns)\b/i

function texts(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (typeof value === 'function') return texts((value as (title: string | null) => unknown)('Placeholder')).concat(texts((value as (title: string | null) => unknown)(null)))
  return value && typeof value === 'object' ? Object.values(value).flatMap(texts) : []
}

describe('opportunities wording', () => {
  it('shows the owner’s lines word for word', () => {
    expect([wording.OPPORTUNITY_NOTICE, wording.CHECKED_BADGE_NOTE, wording.NOT_AN_OFFER_CONFIRMATION, wording.CHECKED_BADGE]).toEqual(OWNER_LINES)
  })

  it('changes the notice version with the notice: requests store both', () => {
    // Changing the notice? Give it a new version, then update this pair.
    expect([wording.OPPORTUNITY_NOTICE_VERSION, wording.OPPORTUNITY_NOTICE.length]).toEqual(['2026-12-24', 211])
  })

  it('avoids the four words everywhere else', () => {
    for (const text of texts({ ...wording })) if (!OWNER_LINES.includes(text)) expect(text).not.toMatch(AVOIDED)
  })

  it('avoids them in the section’s pages and components too', () => {
    const folders = ['src/features/opportunities', 'src/app/(app)/opportunities', 'src/app/(app)/admin/opportunities', 'src/app/(app)/organizations/[slug]/opportunities'].filter((folder) => existsSync(folder))
    const files = folders.flatMap((folder) => execSync(`find "${folder}" -name '*.ts' -o -name '*.tsx'`, { encoding: 'utf8' }).trim().split('\n'))
      .filter((file) => !/\.test\.tsx?$|test-fixtures|\/wording\.ts$|public-offer-warnings/.test(file))
    expect(files.length).toBeGreaterThan(5)
    for (const file of files) {
      const code = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
      expect(code.match(AVOIDED)?.[0] ?? null, file).toBeNull()
    }
  })
})
