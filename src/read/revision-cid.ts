import {base32upper} from 'multiformats/bases/base32'
import {CID} from 'multiformats/cid'

// Decode the same base32 and base58btc spellings as Seed without rewriting the input address.
export function parseRevisionCid(value: string): CID {
  return CID.parse(value, value.startsWith(base32upper.prefix) ? base32upper.decoder : undefined)
}
