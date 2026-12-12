import {base32upper} from 'multiformats/bases/base32'
import {CID} from 'multiformats/cid'

// Decode the same base32 and base58btc spellings as Seed without rewriting the input address.
export function parseRevisionCid(value: string): CID {
  return CID.parse(value, value.startsWith(base32upper.prefix) ? base32upper.decoder : undefined)
}

// A daemon may reorder heads or serialize a base58btc CID in base32. Compare identities, not wire spellings.
export function sameVersion(requested: string, returned: unknown): boolean {
  if (typeof returned !== 'string') return false
  if (requested === returned) return true // the address parser already validated the requested heads
  const canonical = (v: string) =>
    v
      .split('.')
      .map((h) => parseRevisionCid(h).toString())
      .sort()
      .join('.')
  try {
    return canonical(requested) === canonical(returned)
  } catch {
    return false
  }
}
