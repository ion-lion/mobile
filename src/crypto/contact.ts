import {base58btc} from 'multiformats/bases/base58'
import {strictEncode} from './vendor/codecs.js'
import {wireTimestamp} from './primitives'
import {signObject} from './signing'
import type {PrincipalSigner} from './signer'

export type ContactSubscribe = {site?: boolean; profile?: boolean}

/** Desktop client Contact format. An update replaces the entire record, not just its name. */
export async function signContactName(
  signer: PrincipalSigner,
  subject: string,
  name: string,
  nowMs: number,
  previous?: {id: string; subscribe?: ContactSubscribe},
): Promise<Uint8Array> {
  const contact: Record<string, unknown> = {
    type: 'Contact',
    signer: signer.principal,
    sig: new Uint8Array(64),
    ts: wireTimestamp(nowMs),
  }
  if (previous) {
    const [owner, tsid, ...rest] = previous.id.split('/')
    if (owner !== base58btc.encode(signer.principal) || !tsid || rest.length || base58btc.decode(tsid).length !== 10)
      throw new Error('Invalid contact record ID.')
    contact.id = tsid
    contact.account = signer.principal
  }
  const {site, profile} = previous?.subscribe ?? {}
  if (site || profile) contact.subscribe = {...(site && {site}), ...(profile && {profile})}
  if (name) contact.name = name
  // No subject = tombstone. Clearing a followed person's name MUST retain the subject and subscriptions.
  if (name || site || profile) contact.subject = base58btc.decode(subject)
  else if (!previous) throw new Error('No contact record to remove.')
  contact.sig = await signObject(signer, contact)
  return strictEncode(contact)
}
