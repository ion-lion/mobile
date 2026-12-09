import {CID} from 'multiformats/cid'
import {createProfilePublishBlobs, principalFromEd25519, principalFromString, yieldCryptoTurn} from '../crypto/index'
import {encode} from '../crypto/cbor'
import {signerFor, type SecretStore} from '../identity/index'
import {previousProfile} from '../profile/load'
import {api, apiUrl} from './client'

const keys = {name: 'name', logo: 'seedExperimentalLogo', favicon: 'icon', cover: 'cover'} as const
export type SpaceIdentity = Record<keyof typeof keys, string>
const fields = Object.keys(keys) as (keyof SpaceIdentity)[]
const empty: SpaceIdentity = {name: '', logo: '', favicon: '', cover: ''}
const success = {ok: true, error: ''}
const failure = (error: string) => ({ok: false, error})
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

async function readRoot(server: string, uid: string) {
  // Reject paths, selectors, and pinned versions before constructing the request.
  principalFromString(uid)
  const result = await api(server, 'Resource', {id: `hm://${uid}`})
  const doc = result?.document
  if (
    result?.type !== 'document' ||
    doc?.account !== uid ||
    doc.path !== '' ||
    typeof doc.version !== 'string' ||
    !doc.version
  ) {
    throw new Error('Only the live space home can be edited.')
  }
  if (doc.visibility && doc.visibility !== 'PUBLIC') throw new Error('Cannot edit a non-public space home here.')
  if (!doc.metadata || typeof doc.metadata !== 'object' || Array.isArray(doc.metadata)) {
    throw new Error('The space metadata is unreadable.')
  }
  const identity = {...empty}
  for (const field of fields) {
    const value = doc.metadata[keys[field]]
    if (value == null) continue
    if (typeof value !== 'string') throw new Error(`The space ${field} is unreadable.`)
    identity[field] = value
  }
  return {doc, identity}
}

export async function loadSpaceIdentity(server: string, uid: string): Promise<SpaceIdentity & {error: string}> {
  try {
    return {...(await readRoot(server, uid)).identity, error: ''}
  } catch (e) {
    return {...empty, error: message(e)}
  }
}

// If a response is lost before indexing catches up, replay the *same* content-addressed
// Change/Ref for the same heads and patch, not another revision with a new timestamp.
type Attempt = {intent: string; edits: string; cid: string; genesis: string; timestampMs: number}
const uncertain = new Map<string, Attempt>()
const saving = new Set<string>()

async function includesChange(server: string, uid: string, doc: any, attempt: Attempt): Promise<boolean> {
  if (doc.genesis !== attempt.genesis) return false
  if (doc.version.split('.').includes(attempt.cid)) return true
  // Another edit may already have advanced the heads. ListChanges describes the latest version only.
  const history = await api(server, 'ListChanges', {targetId: `hm://${uid}`})
  return history?.latestVersion === doc.version && history.changes?.some((c: any) => c.id === attempt.cid)
}

export async function saveSpaceIdentity(
  store: SecretStore,
  server: string,
  uid: string,
  signer: string,
  baseline: SpaceIdentity,
  draft: SpaceIdentity,
  nowMs: number,
): Promise<{ok: boolean; error: string}> {
  if (!uid || signer !== uid) return failure('Only the space owner can edit these settings.')
  const scope = apiUrl(server, 'Resource', {id: `hm://${uid}`})
  if (saving.has(scope)) return failure('Space identity is already being saved.')
  saving.add(scope)
  try {
    const desired = {...draft, name: draft.name.trim()}
    if (!desired.name) return failure('Enter a space name.')
    const touched = fields.filter((f) => desired[f] !== (f === 'name' ? baseline.name.trim() : baseline[f]))
    if (!touched.length) return failure('No changes to save.')
    for (const f of touched) {
      if (f === 'name' || desired[f] === '') continue
      try {
        if (!desired[f].startsWith('ipfs://')) throw new Error()
        CID.parse(desired[f].slice(7))
      } catch {
        return failure(`Choose a valid image for the ${f}.`)
      }
    }
    if (!signerFor(store, signer)) return failure('The space owner’s key is not available on this device.')
    const {doc, identity} = await readRoot(server, uid)
    const patch: Record<string, string> = {}
    for (const f of touched) {
      if (identity[f] === desired[f]) continue // Already applied, including a previously unconfirmed save.
      if (identity[f] !== baseline[f]) return failure(`The space ${f} changed. Review the current value before saving.`)
      patch[keys[f]] = desired[f]
    }
    const edits = JSON.stringify(touched.map((f) => [f, desired[f]]))
    const last = uncertain.get(scope)
    if (Object.keys(patch).length === 0) {
      if (last?.edits === edits && !(await includesChange(server, uid, doc, last))) {
        return failure('The values are live, but the signed revision is not confirmed. Reload the space.')
      }
      uncertain.delete(scope)
      return success
    }
    const history = await api(server, 'ListChanges', {targetId: `hm://${uid}`})
    const previous = previousProfile(doc, history)
    if (last?.edits === edits && history.changes.some((c: any) => c.id === last.cid)) {
      // An earlier attempt landed, then an editor changed the field back to baseline.
      // It looks writable in a value-only comparison; retrying would undo that newer edit.
      return failure('The space changed after your save. Review the current values before saving.')
    }
    const intent = JSON.stringify([previous, patch])
    const timestampMs = last?.intent === intent ? last.timestampMs : Math.round(nowMs)
    await yieldCryptoTurn()
    const key = signerFor(store, signer) // The owner may have removed the key during the reads.
    if (!key) return failure('The space owner’s key is not available on this device.')
    const signed = await createProfilePublishBlobs(
      {account: uid, metadata: patch, previous, timestampMs},
      {
        principal: principalFromEd25519(key.publicKey),
        sign: async (bytes) => key.sign(bytes),
      },
    )
    const body = encode({blobs: signed.blobs})
    const attempt = {intent, edits, timestampMs, cid: signed.changeCid.toString(), genesis: previous.genesis}
    uncertain.set(scope, attempt)
    let response: Response | undefined
    try {
      response = await fetch(apiUrl(server, 'PublishBlobs', {}), {
        method: 'POST',
        headers: {'Content-Type': 'application/cbor', Accept: 'application/json'},
        body,
        exactTimeout: 15000,
      } as any)
    } catch {
      // A dropped connection does not tell us whether the write landed. Fall through to read-back.
    }
    const unconfirmed = response && !response.ok ? `The server answered ${response.status}. ` : ''
    try {
      const live = await readRoot(server, uid)
      if (
        touched.every((f) => live.identity[f] === desired[f]) &&
        (await includesChange(server, uid, live.doc, attempt))
      ) {
        uncertain.delete(scope)
        return success
      }
    } catch {
      // Even a 2xx is not confirmation. Retry starts with a new live read and baseline comparison.
    }
    return failure(`${unconfirmed}The save is not confirmed. Retry to check the live space.`)
  } catch (e) {
    return failure(message(e))
  } finally {
    saving.delete(scope)
  }
}
