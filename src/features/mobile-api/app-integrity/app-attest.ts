import { createHash, X509Certificate } from 'node:crypto'
import { decodeCbor, type CborValue } from './cbor'
import { certificateExtensionValue, readDer } from './der'

/**
 * Apple App Attest (iOS): checks the attestation object the app got from Apple for a new key, following Apple's
 * "Validating apps that connect to your server" steps:
 *
 * 1. The certificate chain (x5c: key certificate, intermediate) leads to Apple's App Attestation root CA, and each
 *    certificate is within its validity dates.
 * 2. nonce = SHA-256(authData ‖ SHA-256(clientData)) equals the value in the key certificate's extension
 *    1.2.840.113635.100.8.2, so the attestation is for OUR challenge and email.
 * 3. SHA-256 of the key certificate's public key equals the key id the app sent.
 * 4. In authData: the RP id hash is SHA-256("<Team ID>.net.seanshore.app"), the counter is 0, the AAGUID says
 *    "production" (or "development" when allowed), and the credential id equals the key id.
 *
 * A fresh key is attested for each sign-up, so nothing is stored. Every failure has a short reason for the logs.
 */
export const APP_ATTEST_NONCE_OID = '1.2.840.113635.100.8.2'
const AAGUID_PRODUCTION = Buffer.concat([Buffer.from('appattest'), Buffer.alloc(7)])
const AAGUID_DEVELOPMENT = Buffer.from('appattestdevelop')

export type AppAttestConfig = {
  /** "<Apple Team ID>.net.seanshore.app". */
  appId: string
  /** Apple's App Attestation root CA (PEM); null means iOS proofs are refused. */
  rootCaPem: string | null
  /** Development builds (Xcode, EAS development profile) use Apple's development environment. Off in production. */
  allowDevelopment: boolean
}

export type IntegrityResult = { ok: true } | { ok: false; reason: string }

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest()

function field(map: CborValue, key: string) {
  return map instanceof Map ? map.get(key) : undefined
}

function withinValidity(certificate: X509Certificate, now: Date) {
  return new Date(certificate.validFrom) <= now && now <= new Date(certificate.validTo)
}

/** The uncompressed EC point (0x04 ‖ x ‖ y) of a P-256 public key. */
function uncompressedPoint(certificate: X509Certificate) {
  const jwk = certificate.publicKey.export({ format: 'jwk' })
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.x || !jwk.y) return null
  return Buffer.concat([Buffer.from([0x04]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')])
}

/** The nonce inside the extension: SEQUENCE { [1] { OCTET STRING nonce } }. */
function attestedNonce(certificate: X509Certificate) {
  const value = certificateExtensionValue(certificate.raw, APP_ATTEST_NONCE_OID)
  if (!value) return null
  const sequence = readDer(value, 0)
  if (sequence.tag !== 0x30) return null
  const tagged = readDer(value, sequence.contentStart)
  if (tagged.tag !== 0xa1) return null
  const octets = readDer(value, tagged.contentStart)
  if (octets.tag !== 0x04) return null
  return value.subarray(octets.contentStart, octets.end)
}

export function verifyAppAttestation(input: {
  attestation: string
  keyId: string
  clientData: string
  config: AppAttestConfig
  now: Date
}): IntegrityResult {
  const { config } = input
  if (!config.rootCaPem) return { ok: false, reason: 'root_ca_missing' }
  try {
    const keyId = Buffer.from(input.keyId, 'base64')
    if (keyId.length !== 32) return { ok: false, reason: 'key_id_shape' }

    const object = decodeCbor(Buffer.from(input.attestation, 'base64'))
    if (field(object, 'fmt') !== 'apple-appattest') return { ok: false, reason: 'format' }
    const statement = field(object, 'attStmt')
    const chain = field(statement ?? null, 'x5c')
    const authData = field(object, 'authData')
    if (!Array.isArray(chain) || chain.length !== 2 || !chain.every((entry) => Buffer.isBuffer(entry)) || !Buffer.isBuffer(authData)) {
      return { ok: false, reason: 'structure' }
    }

    // 1. The chain leads to Apple's root.
    const leaf = new X509Certificate(chain[0] as Buffer)
    const intermediate = new X509Certificate(chain[1] as Buffer)
    const root = new X509Certificate(config.rootCaPem)
    const chainOk = leaf.checkIssued(intermediate) && leaf.verify(intermediate.publicKey)
      && intermediate.checkIssued(root) && intermediate.verify(root.publicKey)
    if (!chainOk) return { ok: false, reason: 'chain' }
    if (![leaf, intermediate, root].every((certificate) => withinValidity(certificate, input.now))) return { ok: false, reason: 'validity' }

    // 2. The nonce binds the attestation to this challenge and email.
    const expectedNonce = sha256(Buffer.concat([authData, sha256(input.clientData)]))
    const nonce = attestedNonce(leaf)
    if (!nonce || !nonce.equals(expectedNonce)) return { ok: false, reason: 'nonce' }

    // 3. The key id is the hash of the attested public key.
    const point = uncompressedPoint(leaf)
    if (!point || !sha256(point).equals(keyId)) return { ok: false, reason: 'key_id' }

    // 4. authData: our app, a new key, the right environment, the same key id.
    if (authData.length < 55) return { ok: false, reason: 'auth_data' }
    if (!authData.subarray(0, 32).equals(sha256(config.appId))) return { ok: false, reason: 'app_id' }
    if (authData.readUInt32BE(33) !== 0) return { ok: false, reason: 'counter' }
    const aaguid = authData.subarray(37, 53)
    const environmentOk = aaguid.equals(AAGUID_PRODUCTION) || (config.allowDevelopment && aaguid.equals(AAGUID_DEVELOPMENT))
    if (!environmentOk) return { ok: false, reason: 'environment' }
    const credentialLength = authData.readUInt16BE(53)
    if (!authData.subarray(55, 55 + credentialLength).equals(keyId)) return { ok: false, reason: 'credential_id' }

    return { ok: true }
  } catch {
    return { ok: false, reason: 'malformed' }
  }
}
