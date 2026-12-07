import {CID} from 'multiformats/cid'
import {base64} from '@scure/base'
import {createChange, createChangeOps, type DocumentOperation} from '../crypto/change'
import {createVersionRef} from '../crypto/ref'
import {b64url, principalFromEd25519, randomBytes, yieldCryptoTurn} from '../crypto/primitives'
import {encode} from '../crypto/cbor'
import type {AnySigner} from '../crypto/signer'
import {type HMPublishBlobsInput, hmIdPathToEntityQueryPath} from '../crypto/types'
import {signerFor, type SecretStore} from '../identity/index'
import {previousProfile} from '../profile/load'
import {parseSeedAddress} from './address'
import {api} from './client'
import {hmUrl, refOf} from './ids'

/** Send one dependency-ordered batch. A network error is not proof that the write failed. */
function postPublishBlobs(server: string, {blobs}: HMPublishBlobsInput): Promise<Response> {
  return fetch(`${server.replace(/\/+$/, '')}/api/PublishBlobs`, {
    method: 'POST',
    headers: {'Content-Type': 'application/cbor', Accept: 'application/json'},
    body: encode({blobs: blobs.map(({cid, data}) => (cid ? {cid, data} : {data}))}),
    exactTimeout: 15000,
  } as any)
}

const TYPE = 'hm://hyper.media/tool'
// Output of desktop toolCodeFolder(TOOL_CODE_TEMPLATE), Seed 32bf8c1f. This fixed two-block
// UnixFS folder avoids importing a filesystem/chunking library on the phone. index.ts is a raw leaf.
const FILE = 'bafkreieg32qec3ajsorhe4xhyatx6pxhjvqa7at5jsmwvp5xti2mekhoj4'
const DIR = 'bafybeicn7oky3oaxeega6pl4n6w6rmvwhdtik4pjw2fxbmvxczvidzz2uq'
const STARTER = 'export default async function (input) {\n  return {}\n}\n'
const DIRECTORY_BYTES = 'EjIKJAFVEiCG3qBBbAmTonJy58Anfz7nTWAPgn1MmWq/t5o0wijuTxIIaW5kZXgudHMYNgoCCAE='
const TAKEN = 'That name is taken at this destination. Choose another name.'

// Desktop pathNameify + freeChildId's empty-slug fallback, but never silently take a numbered path.
function slug(name: string) {
  return (
    name
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[–—]/g, '-')
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^[-_]+|[-_]+$/g, '') || 'untitled'
  )
}

function destination(id: string) {
  const a = parseSeedAddress(id)
  if (
    a.kind !== 'seed' ||
    a.source.kind !== 'account' ||
    (a.target.kind !== 'publication' && a.target.kind !== 'resource') ||
    a.rawQuery !== null ||
    a.rawFragment !== null ||
    hmUrl(refOf(a.source.uid, a.target.path)) !== id
  )
    throw new Error('Choose a live, canonical Seed destination, not a link to a version or view.')
  return {id, uid: a.source.uid, path: hmIdPathToEntityQueryPath(a.target.path)}
}
type Destination = ReturnType<typeof destination>

function liveDocument(resource: any, at: Destination) {
  const d = resource?.document
  if (resource?.type !== 'document' || d?.account !== at.uid || d.path !== at.path || !d.metadata)
    throw new Error('This destination has moved or could not be verified. Reopen its live page.')
  if (
    d.visibility !== undefined &&
    !['PUBLIC', 'UNSPECIFIED', 0, 1, 'RESOURCE_VISIBILITY_PUBLIC', 'RESOURCE_VISIBILITY_UNSPECIFIED'].includes(
      d.visibility,
    )
  )
    throw new Error('Tool creation requires a public destination.')
  return d
}

function hostKind(doc: any, at: Destination) {
  const type = doc.metadata.type
  if (type === 'hm://hyper.media/app') return 'app'
  if (type === 'hm://hyper.media/agent') return 'agent'
  return !at.path && type !== TYPE ? 'space' : null
}

/** Same receiver for ListCapabilities and PublishBlobs: it already has the grant. Never invent
 * a capability, substitute a signer, or infer write permission from a readable document. */
async function writeAccess(server: string, at: Destination, signerUid: string, descendants: boolean) {
  if (at.uid === signerUid) return undefined
  const {capabilities} = await api(server, 'ListCapabilities', {targetId: at.id})
  const cap =
    Array.isArray(capabilities) &&
    capabilities.find((c) => {
      if (
        !c ||
        !c.id ||
        (c.account || c.issuer) !== at.uid ||
        c.delegate !== signerUid ||
        (c.role !== 'WRITER' && c.role !== 'AGENT') ||
        typeof c.path !== 'string'
      )
        return false
      const recursive = !c.isExact && !c.noRecursive
      return (c.path === at.path && (!descendants || recursive)) || (recursive && at.path.startsWith(c.path + '/'))
    })
  if (!cap)
    throw new Error(
      'The selected identity cannot write here. Ask for writer access to this destination and its children.',
    )
  return CID.parse(cap.id).toString()
}

function localSigner(store: SecretStore | undefined, uid: string): AnySigner {
  const key = store && uid && signerFor(store, uid)
  if (!key) throw new Error('The selected signing identity is not on this device.')
  return {
    principal: principalFromEd25519(key.publicKey),
    sign: async (bytes) => {
      await yieldCryptoTurn()
      return key.sign(bytes)
    },
  }
}

async function checkParent(server: string, at: Destination, kind: string) {
  if (!['app', 'agent', 'space'].includes(kind)) throw new Error('Select an app, agent or space to create a tool.')
  const doc = liveDocument(await api(server, 'Resource', {id: at.id}), at)
  if (hostKind(doc, at) !== kind)
    throw new Error('This is no longer the selected kind of destination. Reopen its page.')
  return doc
}

export async function checkToolCreation(
  server: string,
  parentId: string,
  signerUid: string,
  kind: string,
  store?: SecretStore,
): Promise<void> {
  localSigner(store, signerUid)
  const at = destination(parentId)
  await checkParent(server, at, kind)
  await writeAccess(server, at, signerUid, true)
}

async function signedVersion(
  at: Destination,
  ops: DocumentOperation[],
  timestampMs: number,
  capability: string | undefined,
  signer: AnySigner,
  previous?: ReturnType<typeof previousProfile>,
) {
  const {unsignedBytes} = createChangeOps({
    ops,
    timestampMs,
    ...(previous && {
      genesisCid: CID.parse(previous.genesis),
      deps: previous.version.split('.').map((h) => CID.parse(h)),
      depth: previous.depth + 1,
    }),
  })
  const change = await createChange(unsignedBytes, signer)
  const cid = change.cid.toString()
  const ref = await createVersionRef(
    {
      space: at.uid,
      path: at.path,
      version: cid,
      genesis: previous?.genesis ?? cid,
      generation: previous?.generation ?? timestampMs,
      timestampMs,
      capability,
    },
    signer,
  )
  return {cid, blobs: [{data: change.bytes, cid}, ...ref.blobs]}
}

function childLinks(doc: any, child: string) {
  if (!Array.isArray(doc.content)) throw new Error('The host tool list could not be verified.')
  return doc.content.filter(
    (n: any) =>
      n?.block?.type === 'Embed' && typeof n.block.link === 'string' && n.block.link.split(/[?#]/)[0] === child,
  )
}

const creating = new Set<string>()
export async function publishTool(
  server: string,
  parentId: string,
  signerUid: string,
  kind: string,
  name: string,
  description: string,
  now: number,
  store?: SecretStore,
): Promise<string> {
  name = name.trim()
  description = description.trim()
  if (!name) throw new Error('Enter a tool name.')
  const time = Math.floor(now)
  if (!Number.isSafeInteger(time) || time <= 0) throw new Error('Check the device clock before creating a tool.')
  const parent = destination(parentId)
  const child = destination(`${parent.id}/${slug(name)}`)
  if (creating.has(child.id)) throw new Error('Already creating a tool at this address.')
  creating.add(child.id)
  try {
    const signer = localSigner(store, signerUid)
    const doc = await checkParent(server, parent, kind)
    const hosted = kind !== 'space'
    const hostAccess = await writeAccess(server, parent, signerUid, false)
    const access = await writeAccess(server, child, signerUid, false)
    const attrs = {type: TYPE, name, summary: description, code: `ipfs://${DIR}`}
    const tool = await signedVersion(
      child,
      [{type: 'SetAttributes', attrs: Object.entries(attrs).map(([k, value]) => ({key: [k], value}))}],
      time,
      access,
      signer,
    )
    const blobs: HMPublishBlobsInput['blobs'] = [
      {cid: FILE, data: new TextEncoder().encode(STARTER)},
      {cid: DIR, data: base64.decode(DIRECTORY_BYTES)},
      ...tool.blobs,
    ]
    if (hosted) {
      if (childLinks(doc, child.id).length) throw new Error(TAKEN)
      const history = await api(server, 'ListChanges', {targetId: parent.id})
      let base: ReturnType<typeof previousProfile>
      try {
        base = previousProfile(doc, history)
      } catch {
        throw new Error('The host history is incomplete or changed. Reload its page.')
      }
      const heads = new Set(base.version.split('.'))
      let hostTime = time
      for (const c of history.changes)
        if (heads.has(c.id) && c.createTime) {
          const t = Date.parse(c.createTime)
          if (Number.isFinite(t)) hostTime = Math.max(hostTime, t + 1)
        }
      const id = b64url.encode(randomBytes(6))
      // An unanchored MoveBlocks inserts at the front. Move ONLY the new Card: never
      // replace the host body or reorder existing blocks, including concurrent edits.
      const host = await signedVersion(
        parent,
        [
          {type: 'ReplaceBlock', block: {type: 'Embed', id, text: '', annotations: [], link: child.id, view: 'Card'}},
          {type: 'MoveBlocks', parent: '', blocks: [id]},
        ],
        hostTime,
        hostAccess,
        signer,
        base,
      )
      blobs.push(...host.blobs)
    }
    // Last check before sending. The protocol has no conditional create or server-side path lock.
    const current = await api(server, 'Resource', {id: child.id})
    if (['document', 'redirect', 'tombstone', 'comment'].includes(current?.type)) throw new Error(TAKEN)
    if (
      current?.type !== 'not-found' ||
      (current.id &&
        (current.id.uid !== child.uid ||
          !Array.isArray(current.id.path) ||
          hmIdPathToEntityQueryPath(current.id.path) !== child.path ||
          current.id.version ||
          current.id.blockRef))
    )
      throw new Error('Could not verify that the tool name is free. Nothing was published.')
    let status = ''
    try {
      const r = await postPublishBlobs(server, {blobs})
      if (!r.ok) status = ` (HTTP ${r.status})`
    } catch {
      /* A lost reply can follow a successful write. Read both resources; never resend. */
    }
    try {
      const [r, host] = await Promise.all([
        api(server, 'Resource', {id: child.id}),
        hosted ? checkParent(server, parent, kind) : Promise.resolve(null),
      ])
      const d = liveDocument(r, child)
      const cards = host && childLinks(host, child.id)
      if (
        d.genesis === tool.cid &&
        d.version === tool.cid &&
        Object.entries(attrs).every(([k, v]) => d.metadata[k] === v) &&
        (!hosted ||
          (host.genesis === doc.genesis &&
            cards.length === 1 &&
            cards[0].block.id &&
            cards[0].block.link === child.id &&
            cards[0].block.attributes?.view === 'Card'))
      )
        return child.id
    } catch {
      /* Confirmation may be unavailable or only part of the write visible. */
    }
    throw new Error(
      `Could not confirm the tool${hosted ? ' and its host Card' : ''}${status}. Check ${
        child.id
      } before trying again.`,
    )
  } finally {
    creating.delete(child.id)
  }
}
