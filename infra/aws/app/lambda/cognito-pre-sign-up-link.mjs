import { createHmac, timingSafeEqual } from 'node:crypto'
import {
  AdminLinkProviderForUserCommand,
  CognitoIdentityProviderClient,
  ListUsersCommand,
} from '@aws-sdk/client-cognito-identity-provider'

// Sign-up protection (owner, 1 Dec): the app gives a sign-up that passed its checks a short signed ticket, sent to
// Cognito as ValidationData. This Lambda checks it for self-service email sign-ups only, so calling Cognito SignUp
// directly with the public client id no longer skips the app's checks. Same format and HMAC string as
// src/features/auth/signup-gate.ts (a contract test pins them equal). SIGNUP_TICKET_MODE=report only logs;
// enforce refuses. The key lives in the SSM parameter named by SIGNUP_TICKET_PARAMETER (read once per container).
export const SIGNUP_TICKET_ATTRIBUTE = 'sns_signup_ticket'
export const SIGNUP_TICKET_TTL_MS = 10 * 60_000
export const SIGNUP_TICKET_ERROR = 'Please sign up on the Sea N Shore website.'
const SSM_PLACEHOLDER = 'set-in-aws-console'
const KEY_READ_TIMEOUT_MS = 2_000
// The Lambda Node.js runtime ships AWS SDK v3; loaded lazily so only an email sign-up ever creates the SSM client.
const SSM_MODULE = '@aws-sdk/client-ssm'

function signatureOf(key, email, expiresAt) {
  return createHmac('sha256', key).update(`sns-signup-ticket|v1|${email.trim().toLowerCase()}|${expiresAt}`).digest('hex')
}

/** "v1.<expires ms>.<hex HMAC>" for this email, expiring in the future and at most 10 minutes ahead. */
export function verifySignupTicket(key, email, ticket, now) {
  if (typeof ticket !== 'string' || typeof email !== 'string') return false
  const match = /^v1\.(\d{13})\.([0-9a-f]{64})$/.exec(ticket)
  if (!match) return false
  const expiresAt = Number(match[1])
  if (!(expiresAt > now) || expiresAt - now > SIGNUP_TICKET_TTL_MS) return false
  const wanted = Buffer.from(signatureOf(key, email, expiresAt), 'hex')
  const actual = Buffer.from(match[2], 'hex')
  return wanted.length === actual.length && timingSafeEqual(wanted, actual)
}

/** A usable key (not empty, not the placeholder, at least 16 characters), else null. */
function configuredKey(value) {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  return trimmed && trimmed !== SSM_PLACEHOLDER && trimmed.length >= 16 ? trimmed : null
}

async function defaultReadParameter(name) {
  const { GetParameterCommand, SSMClient } = await import(SSM_MODULE)
  const response = await new SSMClient({}).send(new GetParameterCommand({ Name: name, WithDecryption: true }))
  return response?.Parameter?.Value
}

// Round 14 (2.7): disposable / temporary email domains refused for self-service sign-up
// (PreSignUp_SignUp only). This Lambda ships as a single file, so the list is an exact copy of
// src/lib/auth/disposable-email.ts; a contract test fails when the two differ.
export const DISPOSABLE_EMAIL_DOMAINS = Object.freeze([
  '0-mail.com', '10mail.org', '10minemail.com', '10minutemail.co.uk', '10minutemail.com',
  '10minutemail.net', '1secmail.com', '1secmail.net', '1secmail.org', '20minutemail.com',
  '20minutemail.it', 'anonbox.net', 'anonymbox.com', 'armyspy.com', 'binkmail.com', 'bobmail.info',
  'burnermail.io', 'byom.de', 'chacuo.net', 'cool.fr.nf', 'correotemporal.org', 'courriel.fr.nf',
  'crazymailing.com', 'cuvox.de', 'dayrep.com', 'discard.email', 'discardmail.com',
  'discardmail.de', 'dispomail.eu', 'disposableaddress.com', 'disposableemailaddresses.com',
  'disposableinbox.com', 'dispose.it', 'dispostable.com', 'dodgeit.com', 'dodgit.com',
  'dropmail.me', 'dumpmail.de', 'easytrashmail.com', 'einrot.com', 'emailfake.com',
  'emailondeck.com', 'emailsensei.com', 'emailtemporanea.com', 'emailtemporanea.net',
  'emailtemporar.ro', 'emailtemporario.com.br', 'emltmp.com', 'fakeinbox.com', 'fakemail.fr',
  'fakemail.net', 'fakemailgenerator.com', 'filzmail.com', 'fleckens.hu', 'getairmail.com',
  'getnada.com', 'getonemail.com', 'grr.la', 'guerrillamail.biz', 'guerrillamail.com',
  'guerrillamail.de', 'guerrillamail.info', 'guerrillamail.net', 'guerrillamail.org',
  'guerrillamailblock.com', 'gustr.com', 'harakirimail.com', 'hidemail.de', 'hulapla.de',
  'inboxbear.com', 'inboxkitten.com', 'incognitomail.com', 'incognitomail.org', 'jetable.com',
  'jetable.fr.nf', 'jetable.net', 'jetable.org', 'jourrapide.com', 'kasmail.com', 'klzlk.com',
  'koszmail.pl', 'kurzepost.de', 'lroid.com', 'mail-temp.com', 'mail-temporaire.fr', 'mail.tm',
  'mail7.io', 'mailcatch.com', 'maildrop.cc', 'maildu.de', 'mailexpire.com', 'mailforspam.com',
  'mailfreeonline.com', 'mailhazard.com', 'mailimate.com', 'mailin8r.com', 'mailinator.com',
  'mailinator.net', 'mailinator.org', 'mailinator2.com', 'mailmetrash.com', 'mailmoat.com',
  'mailnesia.com', 'mailnull.com', 'mailpoof.com', 'mailsac.com', 'mailscrap.com', 'mailshell.com',
  'mailslurp.com', 'mailtemp.info', 'mailtemporaire.com', 'mailtothis.com', 'mailzilla.com',
  'mega.zik.dj', 'meltmail.com', 'mintemail.com', 'moakt.cc', 'moakt.co', 'moakt.com',
  'mohmal.com', 'moncourrier.fr.nf', 'monemail.fr.nf', 'monmail.fr.nf', 'mt2015.com', 'mvrht.com',
  'my10minutemail.com', 'mytemp.email', 'mytempemail.com', 'mytrashmail.com', 'nada.email',
  'neverbox.com', 'no-spam.ws', 'noclickemail.com', 'nomail.xl.cx', 'nospam.ze.tc', 'nospamfor.us',
  'nowmymail.com', 'objectmail.com', 'obobbo.com', 'onewaymail.com', 'owlpic.com', 'pokemail.net',
  'pookmail.com', 'proxymail.eu', 'put2.net', 'quickinbox.com', 'rcpt.at', 'receiveee.com',
  'rhyta.com', 'rmqkr.net', 'rppkn.com', 'safetymail.info', 'schafmail.de',
  'selfdestructingmail.com', 'sendspamhere.com', 'sharklasers.com', 'shieldemail.com',
  'shitmail.me', 'slopsbox.com', 'smellfear.com', 'snakemail.com', 'sneakemail.com',
  'sofimail.com', 'sogetthis.com', 'soodonims.com', 'spam.la', 'spam4.me', 'spamavert.com',
  'spambob.com', 'spambob.net', 'spambog.com', 'spambog.de', 'spambog.ru', 'spambox.us',
  'spamcero.com', 'spamday.com', 'spamex.com', 'spamfree24.com', 'spamfree24.de', 'spamfree24.org',
  'spamgourmet.com', 'spamherelots.com', 'spamhole.com', 'spaml.com', 'spammotel.com',
  'spamobox.com', 'spamspot.com', 'spamthis.co.uk', 'spamthisplease.com', 'speed.1s.fr',
  'superrito.com', 'suremail.info', 'teleworm.us', 'temp-mail.io', 'temp-mail.org', 'temp-mail.ru',
  'tempail.com', 'tempalias.com', 'tempe-mail.com', 'tempemail.co.za', 'tempemail.com',
  'tempemail.net', 'tempinbox.co.uk', 'tempinbox.com', 'tempm.com', 'tempmail.com', 'tempmail.de',
  'tempmail.dev', 'tempmail.it', 'tempmail.net', 'tempmail.us', 'tempmail2.com',
  'tempmailaddress.com', 'tempmailer.com', 'tempmailer.de', 'tempmailo.com', 'tempomail.fr',
  'temporaryemail.net', 'temporaryemail.us', 'temporaryforwarding.com', 'temporaryinbox.com',
  'temporarymailaddress.com', 'tempr.email', 'tempsky.com', 'thankyou2010.com',
  'thisisnotmyrealemail.com', 'throwam.com', 'throwawayemailaddress.com', 'throwawaymail.com',
  'tmail.ws', 'tmailinator.com', 'tmpmail.net', 'tmpmail.org', 'trash-mail.at', 'trash-mail.com',
  'trash-mail.de', 'trash2009.com', 'trashdevil.com', 'trashdevil.de', 'trashemail.de',
  'trashmail.at', 'trashmail.com', 'trashmail.de', 'trashmail.io', 'trashmail.me', 'trashmail.net',
  'trashmail.org', 'trashmail.ws', 'trashmailer.com', 'trashymail.com', 'trashymail.net',
  'trbvm.com', 'tyldd.com', 'uggsrock.com', 'venompen.com', 'veryrealemail.com', 'vomoto.com',
  'wegwerfadresse.de', 'wegwerfmail.de', 'wegwerfmail.net', 'wegwerfmail.org', 'wh4f.org',
  'whyspam.me', 'willselfdestruct.com', 'wuzupmail.net', 'yepmail.net', 'yomail.info',
  'yopmail.com', 'yopmail.fr', 'yopmail.net', 'zetmail.com', 'zippymail.info', 'zoemail.org',
])

const DISPOSABLE_DOMAIN_SET = new Set(DISPOSABLE_EMAIL_DOMAINS)

export const DISPOSABLE_EMAIL_ERROR = 'disposable_email_blocked: Please use a permanent email address.'

/** True when the address (or a username that is an address) uses a listed domain or a subdomain of one. */
export function isDisposableEmail(value) {
  if (typeof value !== 'string') return false
  const at = value.lastIndexOf('@')
  if (at < 0) return false
  const labels = value.slice(at + 1).trim().toLowerCase().replace(/\.+$/, '').split('.')
  for (let index = 0; index < labels.length - 1; index += 1) {
    if (DISPOSABLE_DOMAIN_SET.has(labels.slice(index).join('.'))) return true
  }
  return false
}

function attribute(user, name) {
  return user?.Attributes?.find((item) => item?.Name === name)?.Value
}

function googleSubject(userName) {
  if (typeof userName !== 'string' || !userName.startsWith('Google_')) return null
  const value = userName.slice('Google_'.length).trim()
  return value || null
}

function normalizedVerifiedEmail(event) {
  const email = event?.request?.userAttributes?.email
  const verified = event?.request?.userAttributes?.email_verified
  if (verified !== 'true' || typeof email !== 'string') return null
  const normalized = email.trim().toLowerCase()
  if (!/^[^\s@"<>]+@[^\s@"<>]+\.[^\s@"<>]+$/.test(normalized)) return null
  return normalized
}

function isEligibleLocalUser(user) {
  if (!user?.Username || user?.Enabled === false || user?.UserStatus === 'EXTERNAL_PROVIDER') return false
  return attribute(user, 'email_verified') === 'true'
}

function filterValue(value) {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

export function createHandler(input = {}) {
  const client = input.client ?? new CognitoIdentityProviderClient({})
  const environment = input.environment ?? process.env
  const readParameter = input.readParameter ?? defaultReadParameter
  const now = input.now ?? Date.now
  const log = input.log ?? ((line) => console.log(line))
  let ticketKey = null

  // Read once per container; a failed or placeholder read is retried on the next sign-up.
  async function loadTicketKey() {
    if (ticketKey) return ticketKey
    const name = typeof environment.SIGNUP_TICKET_PARAMETER === 'string' ? environment.SIGNUP_TICKET_PARAMETER.trim() : ''
    if (!name) return null
    let timer
    try {
      // Cognito waits about 5 seconds for this trigger; a slow read counts as key_unavailable instead.
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), KEY_READ_TIMEOUT_MS) })
      ticketKey = configuredKey(await Promise.race([readParameter(name), timeout]))
    } catch {
      ticketKey = null
    } finally {
      clearTimeout(timer)
    }
    return ticketKey
  }

  async function ticketResult(event) {
    const ticket = event?.request?.validationData?.[SIGNUP_TICKET_ATTRIBUTE]
    if (typeof ticket !== 'string' || !ticket) return 'missing'
    const key = await loadTicketKey()
    if (!key) return 'key_unavailable'
    return verifySignupTicket(key, event?.request?.userAttributes?.email, ticket, now()) ? 'valid' : 'invalid'
  }

  return async function handler(event) {
    // Self-service sign-up only. AdminCreateUser (phone-only members) and Google are never blocked.
    if (event?.triggerSource === 'PreSignUp_SignUp') {
      if (isDisposableEmail(event?.request?.userAttributes?.email) || isDisposableEmail(event?.userName)) {
        throw new Error(DISPOSABLE_EMAIL_ERROR)
      }
      const mode = environment.SIGNUP_TICKET_MODE === 'enforce' ? 'enforce' : 'report'
      const result = await ticketResult(event)
      // One line, no email and no ticket.
      log(`signup_ticket_check result=${result} mode=${mode}`)
      if (mode === 'enforce' && result !== 'valid') throw new Error(SIGNUP_TICKET_ERROR)
      return event
    }
    if (event?.triggerSource !== 'PreSignUp_ExternalProvider') return event

    const sourceSubject = googleSubject(event?.userName)
    const email = normalizedVerifiedEmail(event)
    const userPoolId = event?.userPoolId
    if (!sourceSubject || !email || typeof userPoolId !== 'string' || !userPoolId) return event

    const listed = await client.send(new ListUsersCommand({
      UserPoolId: userPoolId,
      Filter: `email = "${filterValue(email)}"`,
      Limit: 10,
    }))

    const localUsers = (listed.Users ?? []).filter(isEligibleLocalUser)
    if (localUsers.length > 1) throw new Error('ambiguous_existing_account')
    if (localUsers.length === 0) return event

    await client.send(new AdminLinkProviderForUserCommand({
      UserPoolId: userPoolId,
      DestinationUser: {
        ProviderName: 'Cognito',
        ProviderAttributeValue: localUsers[0].Username,
      },
      SourceUser: {
        ProviderName: 'Google',
        ProviderAttributeName: 'Cognito_Subject',
        ProviderAttributeValue: sourceSubject,
      },
    }))

    return event
  }
}

export const handler = createHandler()
