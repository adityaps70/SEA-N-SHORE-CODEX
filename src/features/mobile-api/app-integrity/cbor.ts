/**
 * A minimal CBOR decoder (RFC 8949) for Apple's App Attest attestation object: definite-length maps, arrays, byte and
 * text strings, integers and simple values. Anything else (indefinite lengths, tags, floats) is refused, because an
 * attestation never contains it.
 */
export type CborValue = number | bigint | string | Buffer | boolean | null | CborValue[] | Map<CborValue, CborValue>

export class CborError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CborError'
  }
}

const MAX_ITEMS = 10_000

export function decodeCbor(input: Buffer): CborValue {
  let offset = 0
  let items = 0

  function take(length: number) {
    if (length < 0 || offset + length > input.length) throw new CborError('truncated')
    const slice = input.subarray(offset, offset + length)
    offset += length
    return slice
  }

  function readLength(info: number): number {
    if (info < 24) return info
    if (info === 24) return take(1).readUInt8(0)
    if (info === 25) return take(2).readUInt16BE(0)
    if (info === 26) return take(4).readUInt32BE(0)
    if (info === 27) {
      const value = take(8).readBigUInt64BE(0)
      if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new CborError('length_too_large')
      return Number(value)
    }
    throw new CborError('indefinite_or_reserved_length')
  }

  function item(depth: number): CborValue {
    if (depth > 16) throw new CborError('too_deep')
    if (++items > MAX_ITEMS) throw new CborError('too_many_items')
    const initial = take(1).readUInt8(0)
    const major = initial >> 5
    const info = initial & 0x1f
    switch (major) {
      case 0:
        return readLength(info)
      case 1:
        return -1 - readLength(info)
      case 2:
        return Buffer.from(take(readLength(info)))
      case 3:
        return take(readLength(info)).toString('utf8')
      case 4: {
        const length = readLength(info)
        const values: CborValue[] = []
        for (let index = 0; index < length; index += 1) values.push(item(depth + 1))
        return values
      }
      case 5: {
        const length = readLength(info)
        const map = new Map<CborValue, CborValue>()
        for (let index = 0; index < length; index += 1) {
          const key = item(depth + 1)
          map.set(key, item(depth + 1))
        }
        return map
      }
      case 7:
        if (info === 20) return false
        if (info === 21) return true
        if (info === 22) return null
        throw new CborError('unsupported_simple_value')
      default:
        throw new CborError('unsupported_major_type')
    }
  }

  const value = item(0)
  if (offset !== input.length) throw new CborError('trailing_bytes')
  return value
}
