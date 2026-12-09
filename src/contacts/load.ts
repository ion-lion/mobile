import {cidFromBytes} from '../crypto/blob'
import {encode} from '../crypto/cbor'
import {signContactName, type ContactSubscribe} from '../crypto/contact'
import {principalFromEd25519, yieldCryptoTurn} from '../crypto/primitives'
import {signerFor, type SecretStore} from '../identity/index'
import {parseSeedAddress} from '../read/address'
import {api} from '../read/client'
import {decodeEnvelope} from '../read/superjson'

export type ContactRow = {id: string; account: string; subject: string; name: string; subscribe?: ContactSubscribe}
export type Person = {uid: string; name: string; icon: string}

/** One account-scoped request shared by all the display surfaces, including follow-only records. */
export async function loadContactNames(server: string, account: string): Promise<ContactRow[]> {
  if (!account) return []
  const rows = await api(server, 'AccountContacts', {__value: account})
  if (
    !Array.isArray(rows) ||
    !rows.every(
      (r) =>
        r &&
        r.account === account &&
        typeof r.id === 'string' &&
        typeof r.subject === 'string' &&
        typeof r.name === 'string' &&
        (r.subscribe == null ||
          (typeof r.subscribe === 'object' &&
            !Array.isArray(r.subscribe) &&
            Object.entries(r.subscribe).every(
              ([k, v]) => (k === 'site' || k === 'profile') && typeof v === 'boolean',
            ))),
    )
  ) {
    throw new Error('The server returned unreadable contact records.')
  }
  return rows
}

function isPerson(uid: unknown): uid is string {
  if (typeof uid !== 'string') return false
  const address = parseSeedAddress(`hm://${uid}`)
  return address.kind === 'seed' && address.source.kind === 'account' && address.source.uid === uid
}

/** Public profile and contact-name hits, deduplicated by the subject UID (never a per-hit lookup). */
export async function searchPeople(server: string, account: string, query: string): Promise<Person[]> {
  if (!query.trim()) return []
  const result = await api(server, 'Search', {
    query: query.trim(),
    perspectiveAccountUid: account || undefined,
    entityKindFilter: [1, 4],
    pageSize: 40,
  })
  if (!Array.isArray(result?.entities)) throw new Error('The server returned unreadable search results.')
  const people = new Map<string, Person>()
  for (const hit of result.entities) {
    if ((hit?.type !== 'contact' && hit?.type !== 'profile') || hit.id?.path?.length) continue
    const uid = hit.id?.uid
    if (!isPerson(uid)) continue
    // A published third-party alias can find this UID, but isn't its public profile name.
    const person = people.get(uid) ?? {uid, name: '', icon: ''}
    if (hit.type === 'profile' && typeof hit.title === 'string') person.name = hit.title
    if (!person.icon && typeof hit.icon === 'string') person.icon = hit.icon
    people.set(uid, person)
  }
  return [...people.values()]
}

/** Read immediately before signing so a stale editor does not overwrite existing follows. */
export async function publishContactName(
  store: SecretStore,
  server: string,
  account: string,
  subject: string,
  nameInput: string,
  nowMs: number,
) {
  const name = nameInput.trim()
  const reply = {ok: false, error: '', account, subject, name}
  try {
    if (!isPerson(subject) || account === subject) throw new Error('Choose another person.')
    if (new TextEncoder().encode(name).length > 256) throw new Error('Contact names must be at most 256 UTF-8 bytes.')
    const rows = await loadContactNames(server, account)
    const matches = rows.filter((row) => row.subject === subject)
    if (matches.length > 1) throw new Error('More than one contact record matches this person.')
    const previous = matches[0]
    // AccountContacts exposes only the daemon's first 100 records, without its continuation token.
    if (!previous && rows.length >= 100) throw new Error('Cannot verify whether this contact already exists.')
    const key = signerFor(store, account)
    if (!key) throw new Error('This identity is no longer on this device.')
    if ((!previous && !name) || previous?.name === name) return {...reply, ok: true}
    await yieldCryptoTurn()
    const data = await signContactName(
      {principal: principalFromEd25519(key.publicKey), sign: async (b) => key.sign(b)},
      subject,
      name,
      nowMs,
      previous,
    )
    const r = await fetch(`${server.replace(/\/+$/, '')}/api/PublishBlobs`, {
      method: 'POST',
      exactTimeout: 15000,
      headers: {'Content-Type': 'application/cbor', Accept: 'application/json'},
      body: encode({blobs: [{data}]}) as any,
    } as RequestInit)
    if (!r.ok) throw new Error(`The server refused the contact name (${r.status}).`)
    const receipt = decodeEnvelope(await r.json())
    if (!Array.isArray(receipt?.cids) || receipt.cids.length !== 1 || receipt.cids[0] !== cidFromBytes(data).toString())
      throw new Error('The server did not acknowledge this contact.')
    return {...reply, ok: true}
  } catch (e) {
    return {...reply, error: e instanceof Error ? e.message : String(e)}
  }
}
