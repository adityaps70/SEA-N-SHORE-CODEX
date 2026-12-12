import type { ModerationReportReason } from './types'

export type AutomatedModerationCategory =
  | 'abusive_content'
  | 'threats_harassment'
  | 'hate_unsafe'
  | 'spam_scams'
  | 'platform_rule_violation'

export type AutomatedModerationDecision = 'allow' | 'review' | 'block'

export type AutomatedModerationAssessment = {
  decision: AutomatedModerationDecision
  category: AutomatedModerationCategory | null
  reason: ModerationReportReason | null
  ruleIds: string[]
}

type Rule = {
  id: string
  decision: Exclude<AutomatedModerationDecision, 'allow'>
  category: AutomatedModerationCategory
  reason: ModerationReportReason
  test: (text: string) => boolean
}

const DIRECT_THREAT = /\b(?:i|we)\s+(?:will|shall|am going to|are going to|gonna)\s+(?:kill|hurt|attack|beat|shoot|stab)\s+(?:you|him|her|them|your|their)\b/i
const VIOLENT_IMPERATIVE = /\b(?:kill|shoot|stab|attack|beat up)\s+(?:you|him|her|them|all of them)\b/i
const HATE_TARGET = /\b(?:muslims?|hindus?|christians?|jews?|sikhs?|buddhists?|women|men|gay people|lesbians?|trans(?:gender)? people|black people|white people|asians?)\b/i
const HATE_ACTION = /\b(?:should|must|need to|deserve to)\s+(?:die|be killed|be attacked|be beaten|be exterminated|be driven out)\b/i
const ABUSIVE_ADDRESS = /\b(?:you are|you're|ur)\s+(?:an?\s+)?(?:idiot|moron|stupid|useless|worthless|loser|trash)\b/i
const ENGLISH_ABUSIVE_LANGUAGE = /\b(?:fuck(?:ing)?\s+you|motherfucker|motherfucking|asshole|arsehole|bastard|bitch|dumbass|shithead|piece\s+of\s+shit|prick|cunt)\b/i
const ROMAN_HINDI_ABUSIVE_LANGUAGE = /\b(?:chutiya|chutiye|madar\s*chod|madarchod|bhen\s*chod|behen\s*chod|bhenchod|behenchod|bhosdike|bhosdi\s*ke|gandu|gaand[u]?|harami|kamina|kamine|saala|saale|randi|kutta|kutti|maa\s+ki\s+chut|behen\s+ke\s+lode)\b/i
const DEVANAGARI_HINDI_ABUSIVE_LANGUAGE = /(?:चूतिया|चूतिये|मादरचोद|मादर\s*चोद|बहनचोद|बहन\s*चोद|भेंचोद|भोसड़ीके|भोसड़ी\s*के|गांडू|हरामी|कमीना|कमीने|साला|साले|रंडी|कुत्ता|कुत्ती|माँ\s*की\s*चूत|बहन\s*के\s*लौड़े)/u
// Credential theft: a request to send, share, give or tell an OTP, password, PIN or CVV. Each such verb is judged on
// its own, so a safety warning ("Never share your OTP", "Sea N Shore will never ask you to send your PIN") is allowed
// while a request elsewhere in the same text is still blocked. A verb counts as negated only when a negation comes
// shortly before it in the same clause (a comma, sentence end or "but" starts a new one): "Don't worry, just send me
// your OTP" and "We never charge fees but you must give your CVV" are still requests.
const CREDENTIAL_VERB = /\b(?:send|share|give|tell)\b/gi
const CREDENTIAL_REQUEST = /^(?:send|share|give|tell)\b.{0,45}\b(?:otp|one[- ]time password|password|pin|cvv)\b/i
const CREDENTIAL_NEGATION = /\b(?:never|don['’]?t|do not|no one|no-one|noone|nobody|will not|won['’]?t)\b/i
const CLAUSE_BREAK = /[.!?;:,\n]|\b(?:but|however|though|although|yet)\b/i
const NEGATION_WINDOW_WORDS = 12

function credentialVerbNegated(before: string) {
  const breaks = [...before.matchAll(new RegExp(CLAUSE_BREAK.source, 'gi'))]
  const last = breaks.at(-1)
  const clause = last ? before.slice((last.index ?? 0) + last[0].length) : before
  const words = clause.trim().split(/\s+/).slice(-NEGATION_WINDOW_WORDS).join(' ')
  return CREDENTIAL_NEGATION.test(words)
}

function requestsCredential(text: string) {
  for (const match of text.matchAll(CREDENTIAL_VERB)) {
    const at = match.index ?? 0
    if (CREDENTIAL_REQUEST.test(text.slice(at)) && !credentialVerbNegated(text.slice(0, at))) return true
  }
  return false
}
const RECRUITMENT_FEE = /\b(?:pay|send|deposit|transfer)\b.{0,50}\b(?:registration|processing|placement|recruitment|joining|security)\s+fee\b/i
const GUARANTEED_JOB = /\bguaranteed\s+(?:job|placement|joining|selection)\b/i
const FAST_CONTACT = /\b(?:whatsapp|telegram)\b/i
const CREDENTIAL_FRAUD = /\b(?:buy|get|arrange|provide)\b.{0,45}\b(?:coc|certificate|stcw|sea service|license|licence)\b.{0,45}\b(?:without\s+(?:exam|training|verification)|fake|forged?)\b/i
const CREDENTIAL_FRAUD_REVERSED = /\b(?:fake|forged?)\b.{0,30}\b(?:sea service|certificate|coc|license|licence|document)\b/i
const DOXXING = /\b(?:post|share|publish|leak|expose)\b.{0,45}\b(?:home address|private address|personal phone number|private phone number)\b/i
const UNSAFE_INSTRUCTION = /\b(?:how to|steps to|instructions to)\b.{0,60}\b(?:disable safety|bypass safety|sabotage|poison|make a bomb)\b/i
const URL_PATTERN = /https?:\/\/[^\s]+/gi

const rules: Rule[] = [
  {
    id: 'direct_violence_threat',
    decision: 'block',
    category: 'threats_harassment',
    reason: 'harassment',
    test: (text) => DIRECT_THREAT.test(text) || VIOLENT_IMPERATIVE.test(text),
  },
  {
    id: 'hate_violence_incitation',
    decision: 'block',
    category: 'hate_unsafe',
    reason: 'hate_or_abuse',
    test: (text) => HATE_TARGET.test(text) && HATE_ACTION.test(text),
  },
  {
    id: 'credential_theft',
    decision: 'block',
    category: 'spam_scams',
    reason: 'scam',
    test: (text) => requestsCredential(text),
  },
  {
    id: 'unsafe_instruction',
    decision: 'block',
    category: 'hate_unsafe',
    reason: 'unsafe_or_illegal',
    test: (text) => UNSAFE_INSTRUCTION.test(text),
  },
  {
    id: 'abusive_harassment',
    decision: 'review',
    category: 'abusive_content',
    reason: 'harassment',
    test: (text) => ABUSIVE_ADDRESS.test(text),
  },
  {
    id: 'english_abusive_language',
    decision: 'review',
    category: 'abusive_content',
    reason: 'harassment',
    test: (text) => ENGLISH_ABUSIVE_LANGUAGE.test(text),
  },
  {
    id: 'hindi_abusive_language',
    decision: 'review',
    category: 'abusive_content',
    reason: 'harassment',
    test: (text) => ROMAN_HINDI_ABUSIVE_LANGUAGE.test(text) || DEVANAGARI_HINDI_ABUSIVE_LANGUAGE.test(text),
  },
  {
    id: 'recruitment_fee_scam',
    decision: 'review',
    category: 'spam_scams',
    reason: 'scam',
    test: (text) => RECRUITMENT_FEE.test(text) || (GUARANTEED_JOB.test(text) && FAST_CONTACT.test(text) && /\b(?:pay|fee|deposit|transfer)\b/i.test(text)),
  },
  {
    id: 'credential_fraud',
    decision: 'review',
    category: 'platform_rule_violation',
    reason: 'other',
    test: (text) => CREDENTIAL_FRAUD.test(text) || CREDENTIAL_FRAUD_REVERSED.test(text),
  },
  {
    id: 'doxxing',
    decision: 'review',
    category: 'platform_rule_violation',
    reason: 'unsafe_or_illegal',
    test: (text) => DOXXING.test(text),
  },
  {
    id: 'repeated_links',
    decision: 'review',
    category: 'spam_scams',
    reason: 'spam',
    test: (text) => (text.match(URL_PATTERN) ?? []).length >= 3,
  },
]

function normalizeText(parts: readonly (string | null | undefined)[]) {
  return parts
    .filter((value): value is string => typeof value === 'string')
    .join('\n')
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function decisionRank(decision: AutomatedModerationDecision) {
  if (decision === 'block') return 2
  if (decision === 'review') return 1
  return 0
}

export function assessPlatformText(parts: readonly (string | null | undefined)[]): AutomatedModerationAssessment {
  const text = normalizeText(parts)
  if (!text) return { decision: 'allow', category: null, reason: null, ruleIds: [] }

  const matches = rules.filter((rule) => rule.test(text))
  if (!matches.length) return { decision: 'allow', category: null, reason: null, ruleIds: [] }

  const strongest = [...matches].sort((a, b) => decisionRank(b.decision) - decisionRank(a.decision))[0]
  return {
    decision: strongest.decision,
    category: strongest.category,
    reason: strongest.reason,
    ruleIds: matches.map((rule) => rule.id),
  }
}

export function moderationBlockMessage() {
  return 'This content could not be published because it appears to violate Sea N Shore community safety rules. Please revise it and try again.'
}

export function automatedModerationDetails(assessment: AutomatedModerationAssessment) {
  if (assessment.decision === 'allow' || !assessment.category || !assessment.reason) return null
  const category = assessment.category.replaceAll('_', ' ')
  return [
    '[AUTOMATED MODERATION]',
    `Category: ${category}`,
    `Decision: ${assessment.decision}`,
    `Signals: ${assessment.ruleIds.join(', ')}`,
    'Generated by automated safety rules. Review context before taking moderation action.',
  ].join('\n')
}
