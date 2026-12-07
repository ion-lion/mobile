import {base58btc} from 'multiformats/bases/base58'
import {cidFromBytes} from '../crypto/blob'
import {encode} from '../crypto/cbor'
import {principalFromEd25519, wireTimestamp, yieldCryptoTurn} from '../crypto/primitives'
import {signerFor, type SecretStore} from '../identity/index'
import {parseSeedAddress} from '../read/address'
import {api, apiUrl} from '../read/client'
import {mediaUrl} from '../read/ids'

/** uid is the recipient, account is the granting space. An empty path means space-wide. */
export type DocumentGrant = {id: string; uid: string; account: string; path: string; role: 'owner' | 'writer' | 'agent'}
export type AgentWriteScope = 'none' | 'document' | 'space'

function documentTarget(agentId: string) {
  const id = parseSeedAddress(agentId)
  if (
    id.kind !== 'seed' ||
    id.source.kind !== 'account' ||
    (id.target.kind !== 'publication' && id.target.kind !== 'resource') ||
    id.rawQuery !== null ||
    id.rawFragment !== null ||
    agentId.endsWith('/')
  )
    throw new Error('Choose a plain agent document ID.')
  // Match desktop unpackHmId and the daemon's IRI path (not a URL-decoded display path).
  return {account: id.source.uid, path: id.rawPath}
}

function accountPrincipal(uid: string) {
  const id = parseSeedAddress(`hm://${uid}`)
  if (id.kind !== 'seed' || id.source.kind !== 'account' || id.source.uid !== uid)
    throw new Error('Invalid account ID.')
  return base58btc.decode(uid)
}

/** ListCapabilities includes ancestors in one request. Never infer grants from the agent runtime roster. */
export async function loadDocumentPeople(server: string, agentId: string): Promise<DocumentGrant[]> {
  const target = documentTarget(agentId)
  const reply = await api(server, 'ListCapabilities', {targetId: agentId})
  if (!Array.isArray(reply?.capabilities)) throw new Error('Invalid document capabilities response.')
  const grants: DocumentGrant[] = []
  const ids = new Set<string>()
  for (const cap of reply.capabilities) {
    if (
      !cap ||
      cap.account !== target.account ||
      typeof cap.path !== 'string' ||
      typeof cap.delegate !== 'string' ||
      !cap.delegate ||
      typeof cap.id !== 'string' ||
      !cap.id ||
      ids.has(cap.id)
    )
      continue
    const role = cap.role === 'WRITER' ? 'writer' : cap.role === 'AGENT' ? 'agent' : null
    if (
      !role ||
      (target.path !== cap.path && (cap.isExact || cap.noRecursive || !target.path.startsWith(cap.path + '/')))
    )
      continue
    ids.add(cap.id)
    grants.push({id: cap.id, uid: cap.delegate, account: cap.account, path: cap.path, role})
  }
  grants.push({id: '_owner', uid: target.account, account: target.account, path: '', role: 'owner'})
  return grants
}

/** Pass only successful loadDocumentPeople data and confirmed agent signing account IDs. */
export function agentWriteScopeOf(
  grants: readonly DocumentGrant[],
  agentAccountIds: readonly string[],
  agentId: string,
): AgentWriteScope {
  const target = documentTarget(agentId)
  let scope: AgentWriteScope = 'none'
  for (const grant of grants) {
    if (grant.account !== target.account || !agentAccountIds.includes(grant.uid)) continue
    if (grant.path && grant.path !== target.path && !target.path.startsWith(grant.path + '/')) continue
    if (grant.role !== 'agent' && grant.role !== 'writer') continue
    if (grant.role === 'agent' || !grant.path) return 'space'
    scope = 'document'
  }
  return scope
}

/** Issue a recursive WRITER on this document only. Returns the refreshed list after confirmation. */
export async function grantDocumentWriter(
  server: string,
  agentId: string,
  uid: string,
  ownerUid: string,
  store: SecretStore,
  now: number,
): Promise<DocumentGrant[]> {
  const target = documentTarget(agentId)
  if (ownerUid !== target.account) throw new Error('Only the owner of this space can grant document access.')
  if (!target.path) throw new Error('A grant on the home document would give access to the whole space.')
  if (uid === ownerUid) throw new Error('The owner already has access.')
  const delegate = accountPrincipal(uid)
  const owner = signerFor(store, ownerUid)
  if (!owner) throw new Error('The space owner’s signing key is not on this device.')
  const current = await loadDocumentPeople(server, agentId)
  if (current.some((g) => g.uid === uid && (g.role === 'writer' || g.role === 'agent'))) return current
  await yieldCryptoTurn()
  const unsigned = {
    type: 'Capability',
    signer: principalFromEd25519(owner.publicKey),
    sig: new Uint8Array(64),
    ts: wireTimestamp(now),
    delegate,
    role: 'WRITER',
    path: target.path,
  }
  const data = encode({...unsigned, sig: owner.sign(encode(unsigned))})
  const cid = cidFromBytes(data).toString()
  const response = await fetch(apiUrl(server, 'PublishBlobs', {}), {
    method: 'POST',
    headers: {'Content-Type': 'application/cbor', Accept: 'application/json'},
    redirect: 'error',
    body: encode({blobs: [{data}]}) as BodyInit,
    exactTimeout: 15000,
  } as RequestInit)
  if (!response.ok) throw new Error(`The server refused the document grant (${response.status}).`)
  const unconfirmed = 'The grant was sent but is not confirmed. Reload document access before trying again.'
  const grants = await loadDocumentPeople(server, agentId).catch(() => {
    throw new Error(unconfirmed)
  })
  if (!grants.some((g) => g.id === cid && g.uid === uid && g.role === 'writer' && g.path === target.path))
    throw new Error(unconfirmed)
  return grants
}

export type PeopleAccount = {uid: string; name: string; avatar: string}

/** Fetch presentation metadata without replacing a grant's actual delegate with a profile alias. */
export async function loadPeopleAccount(server: string, uid: string): Promise<PeopleAccount | null> {
  accountPrincipal(uid)
  const result = await api(server, 'Account', {id: uid})
  if (result?.type === 'account-not-found') return null
  if (result?.type !== 'account') throw new Error('Invalid account response.')
  return {uid, name: result.metadata?.name || uid, avatar: mediaUrl(server, result.metadata?.icon, 'S')}
}

/** Use the public account-only candidate picker rather than treating document title hits as accounts. */
export async function searchPeopleAccounts(
  server: string,
  query: string,
  perspectiveAccountUid?: string,
): Promise<PeopleAccount[]> {
  if (!query.trim()) return []
  const results = await api(server, 'MentionCandidates', {mode: 'account', query: query.trim(), perspectiveAccountUid})
  if (!Array.isArray(results)) throw new Error('Invalid account search response.')
  const needle = query.trim().toLowerCase()
  const accounts: PeopleAccount[] = []
  for (const result of results) {
    const uid = result?.id?.uid
    if (result?.type !== 'account' || typeof uid !== 'string') continue
    // The picker includes contextual suggestions as well as search hits.
    if (
      ![uid, result.title, result.publicName, result.petname].some(
        (v) => typeof v === 'string' && v.toLowerCase().includes(needle),
      )
    )
      continue
    accountPrincipal(uid)
    accounts.push({uid, name: result.title || uid, avatar: mediaUrl(server, result.icon, 'S')})
  }
  return accounts
}
