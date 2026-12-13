/** A minimal DER (X.690) reader: enough to read one extension's value out of an X.509 certificate. */
export type DerElement = { tag: number; start: number; contentStart: number; end: number }

export function readDer(input: Buffer, at: number): DerElement {
  if (at + 2 > input.length) throw new Error('der_truncated')
  const tag = input[at]!
  let length = input[at + 1]!
  let contentStart = at + 2
  if (length & 0x80) {
    const bytes = length & 0x7f
    if (bytes === 0 || bytes > 4 || contentStart + bytes > input.length) throw new Error('der_bad_length')
    length = 0
    for (let index = 0; index < bytes; index += 1) length = length * 256 + input[contentStart + index]!
    contentStart += bytes
  }
  const end = contentStart + length
  if (end > input.length) throw new Error('der_truncated')
  return { tag, start: at, contentStart, end }
}

/** The DER encoding of an OID such as 1.2.840.113635.100.8.2, as it appears in a certificate (tag 06 + length). */
export function encodeOid(oid: string) {
  const parts = oid.split('.').map(Number)
  const bytes = [40 * parts[0]! + parts[1]!]
  for (const part of parts.slice(2)) {
    const chunk = [part & 0x7f]
    let rest = Math.floor(part / 128)
    while (rest > 0) {
      chunk.unshift((rest & 0x7f) | 0x80)
      rest = Math.floor(rest / 128)
    }
    bytes.push(...chunk)
  }
  return Buffer.from([0x06, bytes.length, ...bytes])
}

/**
 * The value (the OCTET STRING's contents) of the certificate extension with this OID, or null. An extension is
 * SEQUENCE { OID, BOOLEAN critical OPTIONAL, OCTET STRING value }.
 */
export function certificateExtensionValue(certificateDer: Buffer, oid: string): Buffer | null {
  const encoded = encodeOid(oid)
  const at = certificateDer.indexOf(encoded)
  if (at < 0 || certificateDer.indexOf(encoded, at + 1) >= 0) return null
  let next = readDer(certificateDer, at).end
  let element = readDer(certificateDer, next)
  if (element.tag === 0x01) {
    next = element.end
    element = readDer(certificateDer, next)
  }
  if (element.tag !== 0x04) return null
  return certificateDer.subarray(element.contentStart, element.end)
}
