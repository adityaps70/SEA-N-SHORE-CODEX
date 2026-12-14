import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

/**
 * Apple's refresh token at rest: AES-256-GCM under a key derived for this one purpose (account-security/keys.ts,
 * 'apple-refresh-token'), "v1.<iv>.<ciphertext>.<tag>" in base64url. The token is only ever decrypted to revoke it.
 */
export function sealAppleToken(key: Buffer, token: string) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from('sns-apple-refresh-token|v1'))
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()])
  return ['v1', iv, ciphertext, cipher.getAuthTag()].map((part) => typeof part === 'string' ? part : part.toString('base64url')).join('.')
}

/** The token, or null when the value is not one of ours or the key has changed. */
export function openAppleToken(key: Buffer, sealed: string): string | null {
  const match = /^v1\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{22})$/.exec(sealed)
  if (!match) return null
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(match[1]!, 'base64url'))
    decipher.setAAD(Buffer.from('sns-apple-refresh-token|v1'))
    decipher.setAuthTag(Buffer.from(match[3]!, 'base64url'))
    return Buffer.concat([decipher.update(Buffer.from(match[2]!, 'base64url')), decipher.final()]).toString('utf8')
  } catch {
    return null
  }
}
