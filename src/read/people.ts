import {encode} from '../crypto/cbor'
import {principalFromEd25519, yieldCryptoTurn} from '../crypto/primitives'
import {writerCapability} from '../crypto/writer-capability'
import {loadKeys, signerFor, type SecretStore} from '../identity/index'
import {parseSeedAddress} from './address'
import {api} from './client'
import {mediaUrl, shortId} from './ids'
import {inputKind} from './input-kind'

export type Candidate = {uid: string; name: string; icon: string}
export type Person = Candidate & {role: 'Publisher' | 'Writer' | 'Device' | 'Member'}
export type People = {rows: Person[]; count: number; ownerUid: string; scope: string}
export type PeopleSearch = {rows: Candidate[]; invalid: boolean}
export type GrantResult = {status: 'granted' | 'failed' | 'uncertain'; error: string}
const roleOrder = {Publisher: 0, Writer: 1, Device: 2, Member: 3}

/** Only a bare principal, or the root/profile of an explicit hm:// principal (no selectors). */
export function inviteAccountId(input: string): string | null {
  const text = input.trim()
  const match = /^(?:hm:\/\/([^/?#]+)(?:\/|\/:profile\/?)?|([^\s/:?#]+))$/i.exec(text)
  const uid = match?.[1] || match?.[2]
  if (!uid) return null
  const addr = parseSeedAddress(`hm://${uid}`)
  return addr.kind === 'seed' && addr.source.kind === 'account' && addr.source.uid === uid ? uid : null
}
function principal(value: unknown): value is string {
  return typeof value === 'string' && inviteAccountId(value) === value
}

// The reader supplies a resolved, decoded ref. Never strip a selector or collapse an invalid path to the root.
function target(ref: string) {
  const [uid, ...parts] = ref.split('/')
  if (
    !principal(uid) ||
    parts.some((p) => !p || p === '.' || p === '..' || /^:|^[*]{1,2}$|[?#\\'"\x00-\x1f\x7f]/.test(p))
  ) {
    throw new Error('Invalid document scope.')
  }
  const path = parts.length ? '/' + parts.join('/') : ''
  return {uid, path, targetId: `hm://${uid}${path}`}
}
function row(server: string, uid: string, name: unknown, icon: unknown): Candidate {
  return {
    uid,
    name: typeof name === 'string' && name.trim() ? name : shortId(uid),
    icon: typeof icon === 'string' ? mediaUrl(server, icon, 'S') : '',
  }
}
async function account(server: string, uid: string) {
  const a = await api(server, 'Account', {id: uid})
  if (a?.type === 'account-not-found') return {id: {uid}, metadata: null}
  if (a?.type === 'account' && principal(a.id?.uid)) return a
  throw new Error('Invalid account response.')
}
function covers(scope: string, path: string, exact: boolean) {
  return scope === path || (!exact && (scope === '' || path.startsWith(scope + '/')))
}

/** ListDocumentCollaborators supplies canonical profiles and member rows. Current servers omit AGENT
 * from that projection, so read scoped ListCapabilities as well. Never treat a partial load as zero. */
export async function loadPeople(server: string, ref: string): Promise<People> {
  const {uid, path, targetId} = target(ref)
  const [doc, raw, root] = await Promise.all([
    api(server, 'ListDocumentCollaborators', {targetId}),
    api(server, 'ListCapabilities', {targetId}),
    // Site subscriptions are projected only at the root. Do not use root grants for a child.
    path ? api(server, 'ListDocumentCollaborators', {targetId: `hm://${uid}`}) : null,
  ])
  if (
    doc?.publisherUid !== uid ||
    !doc.accounts?.[uid] ||
    !Array.isArray(doc.parentCapabilities) ||
    !Array.isArray(doc.grantedCapabilities) ||
    !Array.isArray(doc.grantedMembers) ||
    !Array.isArray(doc.members) ||
    !Array.isArray(raw?.capabilities) ||
    (path && (root?.publisherUid !== uid || !root.accounts?.[uid] || !Array.isArray(root.members)))
  )
    throw new Error('Could not load people.')
  const profiles = {...root?.accounts, ...doc.accounts}
  const effective = raw.capabilities.filter(
    (c: any) =>
      c?.account === uid &&
      (c.role === 'WRITER' || c.role === 'AGENT') &&
      typeof c.path === 'string' &&
      covers(c.path, path, c.noRecursive || c.isExact),
  )
  const missing = new Set<string>()
  for (const c of effective) {
    if (!principal(c.delegate)) throw new Error('Invalid capability delegate.')
    if (!profiles[c.delegate]) missing.add(c.delegate)
  }
  await Promise.all(
    [...missing].map(async (id) => {
      profiles[id] = await account(server, id)
    }),
  )
  const byUid = new Map<string, Person>()
  function add(id: string, role: Person['role']) {
    if (!principal(id)) throw new Error('Invalid person.')
    const resolved = profiles[id]?.id.uid ?? id
    if (!principal(resolved)) throw new Error('Invalid profile.')
    const existing = byUid.get(resolved)
    if (existing && roleOrder[existing.role] <= roleOrder[role]) return
    const metadata = profiles[resolved]?.metadata ?? profiles[id]?.metadata
    byUid.set(resolved, {...row(server, resolved, metadata?.name, metadata?.icon), role})
  }
  add(uid, 'Publisher')
  for (const c of [...doc.parentCapabilities, ...doc.grantedCapabilities]) {
    const grant = c.grantId
    if (
      grant?.uid !== uid ||
      !Array.isArray(grant.path ?? []) ||
      !covers(grant.path?.length ? '/' + grant.path.join('/') : '', path, c.isExact || c.noRecursive)
    )
      continue
    if (c.role === 'writer' || c.role === 'agent') add(c.accountUid, c.role === 'writer' ? 'Writer' : 'Device')
  }
  for (const c of effective) add(c.delegate, c.role === 'WRITER' ? 'Writer' : 'Device')
  for (const m of [...doc.grantedMembers, ...(path ? root.members : doc.members)]) {
    // Writer entries in grantedMembers are projections of the capabilities above, not independent grants.
    if (m.role === 'member') add(m.account.uid, 'Member')
  }
  const rows = [...byUid.values()].sort(
    (a, b) => roleOrder[a.role] - roleOrder[b.role] || a.name.localeCompare(b.name) || a.uid.localeCompare(b.uid),
  )
  return {rows, count: rows.length, ownerUid: profiles[uid].id.uid === uid ? uid : '', scope: path || 'Entire space'}
}

/** Directory failures throw, distinct from no matches or a malformed pasted account. */
export async function searchPeople(
  server: string,
  ref: string,
  activeUid: string,
  input: string,
): Promise<PeopleSearch> {
  const {uid: siteUid} = target(ref)
  const query = input.trim()
  if (!query) return {rows: [], invalid: false}
  const uid = inviteAccountId(query)
  if (uid) {
    const a = await account(server, uid)
    return {rows: [row(server, a.id.uid, a.metadata?.name, a.metadata?.icon)], invalid: false}
  }
  if (inputKind(query) !== 'words' || /^[zZ](?:6Mk|Dna)|^[zZ][a-zA-Z0-9]{43,}$|^[a-z][\w.+-]*:|^[/?#]/i.test(query))
    return {rows: [], invalid: true}
  const results = await api(server, 'MentionCandidates', {
    mode: 'account',
    query,
    siteUid,
    perspectiveAccountUid: activeUid || undefined,
  })
  if (!Array.isArray(results)) throw new Error('Could not search people.')
  const found = new Map<string, Candidate>()
  const words = query.toLowerCase().split(/\s+/)
  for (const hit of results) {
    const id = hit?.id?.uid
    if (hit?.type !== 'account' || !principal(id) || hit.id.path?.length || found.has(id)) continue
    // MentionCandidates also returns contextual accounts. Don't display those as name matches.
    if (
      !id.toLowerCase().startsWith(query.toLowerCase()) &&
      ![hit.title, hit.publicName, hit.petname].some(
        (label) => typeof label === 'string' && words.every((word) => label.toLowerCase().includes(word)),
      )
    )
      continue
    found.set(id, row(server, id, hit.title || hit.publicName, hit.icon))
  }
  return {rows: [...found.values()], invalid: false}
}

const failed = (error = 'Failed to grant writer access.'): GrantResult => ({status: 'failed', error})
const granted = (): GrantResult => ({status: 'granted', error: ''})
const uncertain = (): GrantResult => ({
  status: 'uncertain',
  error: 'Writer access is not confirmed. Check access before trying again.',
})

async function publishWriter(
  store: SecretStore,
  server: string,
  ref: string,
  activeUid: string,
  delegateUid: string,
  nowMs: number,
  stillActive: () => boolean,
): Promise<GrantResult> {
  const {uid, path} = target(ref)
  if (!stillActive() || activeUid !== uid || !principal(delegateUid) || delegateUid === uid || !loadKeys(store)[activeUid])
    return failed()
  const before = await loadPeople(server, ref)
  if (before.ownerUid !== activeUid) return failed()
  const existing = before.rows.find((person) => person.uid === delegateUid)
  if (existing?.role === 'Writer') return granted() // An explicit retry after a lost acknowledgement can end here.
  if (existing && existing.role !== 'Member') return failed()
  // Never silently redirect an irreversible grant to a key different from the one that was confirmed.
  if ((await account(server, delegateUid)).id.uid !== delegateUid) return failed()
  await yieldCryptoTurn()
  const key = signerFor(store, activeUid)
  if (!stillActive() || !key || key.accountId !== uid) return failed()
  const blob = await writerCapability(
    {principal: principalFromEd25519(key.publicKey), sign: async (bytes) => key.sign(bytes)},
    delegateUid,
    path,
    nowMs,
  )
  const body = encode({blobs: [blob]})
  // The actor can change while the live list, recipient or signature is being prepared.
  if (!stillActive()) return failed()
  let rejected = false
  try {
    const res = await fetch(`${server.replace(/\/+$/, '')}/api/PublishBlobs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/cbor',
        Accept: 'application/json',
      },
      body,
      exactTimeout: 15000,
    } as any) as Response
    rejected = res.status >= 400 && res.status < 500 && res.status !== 408
  } catch {
    // The request may have reached the daemon. Do not send a second blob.
  }
  try {
    const after = await loadPeople(server, ref)
    if (after.rows.some((person) => person.uid === delegateUid && person.role === 'Writer')) return granted()
  } catch {
    // Read failure must never be translated into confirmed absence or success.
  }
  return rejected ? failed() : uncertain()
}

const publishing = new WeakMap<SecretStore, Map<string, Promise<GrantResult>>>()
/** Takes the active identity, not a chosen alternate signer. Only the local space-owner key can sign.
 * Confirm with the live list even if the response was lost. Concurrent confirms share one attempt. */
export function grantWriter(
  store: SecretStore,
  server: string,
  ref: string,
  activeUid: string,
  delegateUid: string,
  nowMs: number,
  stillActive: () => boolean = () => true,
): Promise<GrantResult> {
  const pending = publishing.get(store) ?? new Map<string, Promise<GrantResult>>()
  publishing.set(store, pending)
  const id = JSON.stringify([server, ref, activeUid, delegateUid])
  const current = pending.get(id)
  if (current) return current
  const request = publishWriter(store, server, ref, activeUid, delegateUid, nowMs, stillActive)
    .catch(() => failed())
    .finally(() => pending.delete(id))
  pending.set(id, request)
  return request
}
