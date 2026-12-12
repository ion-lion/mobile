import {base58btc} from 'multiformats/bases/base58'
import {encodeBlob} from './blob'
import {wireTimestamp} from './primitives'
import {signObject} from './signing'
import type {PrincipalSigner} from './signer'

/** Owner-issued recursive WRITER only. As in the SDK, omit path entirely for a space-wide grant. */
export async function writerCapability(
  signer: PrincipalSigner,
  delegateUid: string,
  path: string,
  timestampMs: number,
) {
  const unsigned = {
    type: 'Capability',
    role: 'WRITER',
    signer: signer.principal,
    delegate: base58btc.decode(delegateUid),
    ts: wireTimestamp(timestampMs),
    sig: new Uint8Array(64),
    ...(path ? {path} : {}),
  }
  const {bytes, cid} = encodeBlob({...unsigned, sig: await signObject(signer, unsigned)})
  return {data: bytes, cid: cid.toString()}
}
