import type { SignupProtection } from './schemas'

/** Sign-up protection as Admin › Settings shows it: one domain or word per line, numbers as typed. */
export type SignupProtectionFormValues = {
  blockedEmailDomains: string
  reservedWords: string
  spikeThresholdPerHour: string
  linkedWindowHours: string
}

export function signupProtectionFormValues(value: SignupProtection): SignupProtectionFormValues {
  return {
    blockedEmailDomains: value.blockedEmailDomains.join('\n'),
    reservedWords: value.reservedWords.join('\n'),
    spikeThresholdPerHour: String(value.spikeThresholdPerHour),
    linkedWindowHours: String(value.linkedWindowHours),
  }
}

/** The non-empty lines of a textarea, trimmed. */
export function formLines(value: string) {
  return value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
}
