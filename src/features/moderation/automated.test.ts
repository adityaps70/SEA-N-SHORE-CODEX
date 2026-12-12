import { describe, expect, it } from 'vitest'
import { assessPlatformText, moderationBlockMessage } from './automated'

describe('automated content moderation', () => {
  it('allows ordinary maritime professional content', () => {
    const result = assessPlatformText([
      'Chief Engineer required for an LPG carrier.',
      'Valid STCW certificates and tanker experience required. Joining in Singapore.',
    ])

    expect(result.decision).toBe('allow')
    expect(result.reason).toBeNull()
    expect(result.ruleIds).toEqual([])
  })

  it('blocks direct threats and violent harassment', () => {
    const result = assessPlatformText(['I will kill you when I see you at the port.'])

    expect(result.decision).toBe('block')
    expect(result.category).toBe('threats_harassment')
    expect(result.reason).toBe('harassment')
    expect(result.ruleIds).toContain('direct_violence_threat')
  })

  it('sends abusive harassment for administrator review', () => {
    const result = assessPlatformText(['You are a useless idiot and should never work on a ship.'])

    expect(result.decision).toBe('review')
    expect(result.category).toBe('abusive_content')
    expect(result.reason).toBe('harassment')
  })

  it('flags explicit English abusive language for administrator review', () => {
    const result = assessPlatformText(['You fucking asshole. Get lost.'])

    expect(result.decision).toBe('review')
    expect(result.category).toBe('abusive_content')
    expect(result.reason).toBe('harassment')
    expect(result.ruleIds).toContain('english_abusive_language')
  })

  it('flags Roman Hindi and Devanagari abusive language for administrator review', () => {
    const romanHindi = assessPlatformText(['Tu chutiya hai, bhosdike.'])
    const devanagari = assessPlatformText(['तू मादरचोद है।'])

    for (const result of [romanHindi, devanagari]) {
      expect(result.decision).toBe('review')
      expect(result.category).toBe('abusive_content')
      expect(result.reason).toBe('harassment')
      expect(result.ruleIds).toContain('hindi_abusive_language')
    }
  })

  it('blocks explicit hate incitement', () => {
    const result = assessPlatformText(['All Muslims should be attacked and driven out.'])

    expect(result.decision).toBe('block')
    expect(result.category).toBe('hate_unsafe')
    expect(result.reason).toBe('hate_or_abuse')
    expect(result.ruleIds).toContain('hate_violence_incitation')
  })

  it('flags recruitment-fee scam patterns for review', () => {
    const result = assessPlatformText([
      'Guaranteed job. Pay the registration fee now and contact us on WhatsApp for immediate joining.',
    ])

    expect(result.decision).toBe('review')
    expect(result.category).toBe('spam_scams')
    expect(result.reason).toBe('scam')
    expect(result.ruleIds).toContain('recruitment_fee_scam')
  })

  it('blocks credential theft requests', () => {
    const result = assessPlatformText(['Send your OTP and password to verify your account immediately.'])

    expect(result.decision).toBe('block')
    expect(result.category).toBe('spam_scams')
    expect(result.reason).toBe('scam')
    expect(result.ruleIds).toContain('credential_theft')
  })

  it('allows safety warnings that tell members never to share an OTP, password or PIN', () => {
    for (const warning of [
      'Never share your OTP or password with anyone.',
      'Sea N Shore will never ask you to send your PIN.',
      'Do not give your CVV to anyone who calls you.',
      "Don't tell anyone your one-time password.",
      'No one from our crewing office will ask you to share your password.',
      'Nobody genuine will tell you to send your OTP.',
      'We will not ask you to send your PIN, and we won\u2019t ask for your CVV either.',
    ]) {
      const result = assessPlatformText([warning])
      expect(result.ruleIds, warning).not.toContain('credential_theft')
      expect(result.decision, warning).toBe('allow')
    }
  })

  it('still blocks credential requests, including ones next to a warning or after an unrelated negation', () => {
    for (const scam of [
      'Send me your OTP to verify.',
      'Please share the OTP you just received so we can confirm your joining.',
      "Don't worry, just send me your OTP to verify your account.",
      'Never mind the email. Share your password with me now.',
      'Never share your OTP with strangers. Send me your PIN instead.',
      'We never charge fees but you must give your CVV for the security check.',
    ]) {
      const result = assessPlatformText([scam])
      expect(result.ruleIds, scam).toContain('credential_theft')
      expect(result.decision, scam).toBe('block')
    }
  })

  it('flags maritime credential fraud as another platform-rule violation', () => {
    const result = assessPlatformText(['Buy a COC without exam and get fake sea service documents.'])

    expect(result.decision).toBe('review')
    expect(result.category).toBe('platform_rule_violation')
    expect(result.reason).toBe('other')
    expect(result.ruleIds).toContain('credential_fraud')
  })

  it('flags repeated promotional links as spam without blocking normal single links', () => {
    expect(assessPlatformText(['Read the guidance at https://example.com once.']).decision).toBe('allow')

    const result = assessPlatformText([
      'Apply now https://spam.example/a https://spam.example/b https://spam.example/c',
    ])
    expect(result.decision).toBe('review')
    expect(result.reason).toBe('spam')
    expect(result.ruleIds).toContain('repeated_links')
  })

  it('uses neutral user-facing copy for blocked submissions', () => {
    expect(moderationBlockMessage()).toMatch(/community safety rules/i)
    expect(moderationBlockMessage()).not.toMatch(/kill|hate|scam/i)
  })
})
