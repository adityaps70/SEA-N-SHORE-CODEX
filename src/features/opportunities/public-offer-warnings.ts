/**
 * Words that suggest a listing asks for money in exchange for shares, or promises an outcome. A match never refuses
 * by itself: the listing goes to the reviewer with a clear warning naming the words, and the reviewer decides.
 * Deliberately broad ("we do not offer shares" is flagged too): a needless warning costs a second look.
 */
const AMOUNT = '(?:returns?|income|profits?|earnings?|pay(?:\\s*|-)outs?|payback|roi)'
const PROMISE = '(?:guarantee[ds]?|assured|fixed|certain|risk[\\s-]*free|sure[\\s-]*shot)'

const PATTERNS: readonly RegExp[] = [
  /\bshares\b(?!\s+(?:a|an|the|our|your|their|his|her|its|this|these)\b)/i,
  /\b(?:share|stock)[\s-]*(?:capital|holders?|holding|certificates?|allotment|price)\b/i,
  /\bequity\b/i,
  /\b(?:stake|ownership)\s+(?:in|of)\s+(?:the|our|this)\s+(?:company|business|firm)\b/i,
  /\b\d{1,3}\s*(?:%|per\s*cent|percent)\s+(?:stake|equity|ownership|returns?|interest)\b/i,
  /\b(?:debentures?|convertible\s+notes?|safe\s+notes?|bonds)\b/i,
  /\b(?:pre[\s-]*)?ipo\b/i,
  /\binvest(?:s|ed|ing|ors?|ments?)?\b/i,
  /\b(?:raise|raising)\s+(?:funds?|money|capital|a\s+round)\b/i,
  /\b(?:fund|capital)[\s-]*rais(?:e|ing)\b/i,
  /\b(?:seed|angel|series\s+[a-e])\s+(?:round|fund(?:ing)?)\b/i,
  /\bcrowd[\s-]*fund(?:ing)?\b/i,
  /\bdividends?\b/i,
  /\bbuy[\s-]*back\b/i,
  new RegExp(`\\b${PROMISE}\\s+(?:\\w+\\s+){0,2}${AMOUNT}\\b`, 'i'),
  new RegExp(`\\b${AMOUNT}\\s+(?:is|are|will\\s+be)\\s+(?:fully\\s+)?${PROMISE}\\b`, 'i'),
  new RegExp(`\\b${AMOUNT}\\s+guarantee[ds]?\\b`, 'i'),
  /\bdouble\s+your\s+money\b/i,
  /\bno\s+risk\b/i,
  /(?:शेयर|निवेश|इक्विटी|गारंटी)/u,
]

/** The words found, as the business wrote them, without repeats. Empty when nothing was found. */
export function publicOfferWarnings(parts: readonly (string | null | undefined)[]): string[] {
  const text = parts.filter(Boolean).join('\n').normalize('NFKC')
  const found = new Map<string, string>()
  for (const pattern of PATTERNS) {
    const match = pattern.exec(text)?.[0].replace(/\s+/g, ' ').trim()
    if (match && !found.has(match.toLowerCase())) found.set(match.toLowerCase(), match)
  }
  // "guaranteed returns" already says "returns guaranteed"-style shorter hits; keep the longest wording only.
  const words = [...found.values()]
  return words.filter((word) => !words.some((other) => other !== word && other.toLowerCase().includes(word.toLowerCase()))).slice(0, 12)
}
