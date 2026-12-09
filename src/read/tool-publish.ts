import {encode as encodeSchema} from '../crypto/cbor'
import {base64} from '@scure/base'
import {CID} from 'multiformats/cid'
import * as digest from 'multiformats/hashes/digest'
import {cidFromBytes} from '../crypto/blob'
import {encode} from '../crypto/cbor'
import {createChange, createChangeOps, type DocumentOperation} from '../crypto/change'
import {principalFromEd25519, sha256, yieldCryptoTurn} from '../crypto/primitives'
import {createVersionRef} from '../crypto/ref'
import {hmIdPathToEntityQueryPath} from '../crypto/types'
import {signerFor, type SecretStore} from '../identity/index'
import {previousProfile} from '../profile/load'
import {parseSeedAddress} from './address'
import {api} from './client'
import {hmUrl, refOf} from './ids'
import {checkToolDraftBase, type ToolDefinitionEdits} from './tool-drafts'

export type ToolPublishTarget = {
  server: string
  toolId: string
  signerUid: string
  // The caller knows if the canonical address came from a pinned/historical view.
  pinned?: boolean
}
export type ToolPublishReceipt = {server: string; toolId: string; signerUid: string; genesis: string; version: string}
export type ToolPublishResult =
  | {kind: 'published' | 'unchanged'; version: string}
  | {kind: 'stale'; latestVersion: string}
  | {kind: 'uncertain'; receipt: ToolPublishReceipt}

type Blob = {cid?: string; data: Uint8Array}
const type = 'hm://hyper.media/tool'
const denied = 'This identity cannot edit the tool. Ask the space owner for writer access to the tool.'

function targetOf(target: ToolPublishTarget) {
  const a = parseSeedAddress(target.toolId)
  if (
    target.pinned ||
    a.kind !== 'seed' ||
    a.source.kind !== 'account' ||
    (a.target.kind !== 'resource' && a.target.kind !== 'publication') ||
    a.rawQuery !== null ||
    a.rawFragment !== null ||
    hmUrl(refOf(a.source.uid, a.target.path)) !== target.toolId
  )
    throw new Error('Open the live tool to edit its definition.')
  return {
    ...target,
    server: target.server.replace(/\/+$/, ''),
    uid: a.source.uid,
    path: hmIdPathToEntityQueryPath(a.target.path),
  }
}
type Target = ReturnType<typeof targetOf>

async function liveTool(at: Target) {
  const resource = await api(at.server, 'Resource', {id: at.toolId})
  const doc = resource?.document
  if (
    resource?.type !== 'document' ||
    doc?.account !== at.uid ||
    doc.path !== at.path ||
    doc.metadata?.type !== type ||
    typeof doc.genesis !== 'string' ||
    !doc.genesis ||
    typeof doc.version !== 'string' ||
    !doc.version ||
    (doc.visibility !== undefined && !['PUBLIC', 'RESOURCE_VISIBILITY_PUBLIC', 1].includes(doc.visibility))
  ) {
    throw new Error('The live public tool could not be verified. Reopen its page.')
  }
  return doc
}

function localKey(store: SecretStore, at: Target) {
  const key = at.signerUid && signerFor(store, at.signerUid)
  if (!key) throw new Error('The selected signing identity is not on this device.')
  return key
}

// The same server handles the grant lookup and upload, so it already has the grant blob.
async function writeAccess(at: Target): Promise<string | undefined> {
  if (at.signerUid === at.uid) return undefined
  const result = await api(at.server, 'ListCapabilities', {targetId: at.toolId})
  if (!Array.isArray(result?.capabilities)) throw new Error('The server could not verify writer access.')
  for (const c of result.capabilities) {
    if (
      !c ||
      (c.account || c.issuer) !== at.uid ||
      c.delegate !== at.signerUid ||
      (c.role !== 'WRITER' && c.role !== 'AGENT') ||
      typeof c.path !== 'string' ||
      typeof c.id !== 'string'
    )
      continue
    if (c.path !== at.path && (c.isExact || c.noRecursive || !at.path.startsWith(c.path + '/'))) continue
    try {
      return CID.parse(c.id).toString()
    } catch {
      // A malformed grant does not grant access; another existing grant may apply.
    }
  }
  throw new Error(denied)
}

/** Throws (fail closed) unless this device identity can write the live tool at this server. */
export async function checkToolWriteAccess(target: ToolPublishTarget, store: SecretStore): Promise<void> {
  const at = targetOf(target)
  localKey(store, at)
  await liveTool(at)
  await writeAccess(at)
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((n, b) => n + b.length, 0))
  let offset = 0
  for (const part of parts) {
    result.set(part, offset)
    offset += part.length
  }
  return result
}

function varint(n: number): Uint8Array {
  const bytes: number[] = []
  while (n >= 128) {
    bytes.push(128 | n % 128)
    n = Math.floor(n / 128)
  }
  bytes.push(n)
  return Uint8Array.from(bytes)
}

function field(tag: number, value: Uint8Array): Uint8Array {
  return concat(Uint8Array.of(tag), varint(value.length), value)
}

// Desktop's single-file UnixFS layout: one raw leaf under a dag-pb Directory. Limit the
// source to a single importer chunk rather than creating a nonstandard large raw block.
function codeFolder(source: string): {url: string; blobs: Blob[]} {
  const text = new TextEncoder().encode(source)
  if (text.length > 262144) throw new Error('index.ts must be at most 256 KiB to publish from mobile.')
  const file = CID.createV1(0x55, digest.create(0x12, sha256(text)))
  const link = concat(
    field(0x0a, file.bytes),
    field(0x12, new TextEncoder().encode('index.ts')),
    Uint8Array.of(0x18),
    varint(text.length),
  )
  const data = concat(field(0x12, link), field(0x0a, Uint8Array.of(0x08, 0x01)))
  const directory = CID.createV1(0x70, digest.create(0x12, sha256(data)))
  return {
    url: `ipfs://${directory}`,
    blobs: [
      {cid: file.toString(), data: text},
      {cid: directory.toString(), data},
    ],
  }
}

// Match desktop's DAG-JSON to IPLD conversion before canonical DAG-CBOR encoding.
function toIpld(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(toIpld)
  if (!value || typeof value !== 'object') return value
  const entries = Object.entries(value)
  if (entries.length === 1 && entries[0]![0] === '/') {
    const link = entries[0]![1]
    if (typeof link === 'string') return CID.parse(link)
    if (link && typeof link.bytes === 'string' && Object.keys(link).length === 1) return base64.decode(link.bytes)
  }
  return Object.fromEntries(entries.map(([key, child]) => [key, toIpld(child)]))
}

const schemaKeys = ['inputSchema', 'outputSchema', 'publicConfigSchema', 'privateConfigSchema'] as const
function buildEdits(edits: ToolDefinitionEdits) {
  const attrs: Extract<DocumentOperation, {type: 'SetAttributes'}>['attrs'] = []
  const blobs = new Map<string, Blob[]>()
  const add = (key: string, value: string | null) => attrs.push({key: [key], value})
  if (edits.name !== undefined) {
    if (!edits.name.trim()) throw new Error('Enter a tool name.')
    add('name', edits.name)
  }
  if (edits.description !== undefined) add('summary', edits.description || null)
  for (const key of schemaKeys) {
    const schema = edits[key]
    if (schema === undefined) continue
    if (schema === null) {
      add(key, null)
      continue
    }
    const data = encodeSchema(toIpld(schema))
    const cid = cidFromBytes(data).toString()
    blobs.set(key, [{cid, data}])
    add(key, `ipfs://${cid}`)
  }
  if (edits.source !== undefined) {
    const folder = codeFolder(edits.source)
    blobs.set('code', folder.blobs)
    add('code', folder.url)
  }
  return {attrs, blobs}
}

const posting = new Set<string>()
const pending = new Map<string, ToolPublishReceipt>()
const scope = (at: {server: string; toolId: string}) => `${at.server}\n${at.toolId}`

/** Read-only reconciliation. A later tip can confirm the exact signed change as an ancestor. */
export async function checkToolPublication(receipt: ToolPublishReceipt): Promise<ToolPublishResult> {
  const at = targetOf(receipt)
  try {
    const doc = await liveTool(at)
    if (doc.genesis === receipt.genesis) {
      const heads = (doc.version as string).split('.')
      let found = heads.includes(receipt.version)
      if (!found) {
        const history = await api(at.server, 'ListChanges', {targetId: at.toolId})
        if (checkToolDraftBase({baseVersion: doc.version}, history?.latestVersion) === 'current') {
          const changes = new Map<string, string[]>(
            history.changes.map((c: {id: string; deps: string[]}) => [c.id, c.deps]),
          )
          const seen = new Set<string>()
          for (let head = heads.pop(); head !== undefined; head = heads.pop()) {
            if (head === receipt.version && changes.has(head)) {
              found = true
              break
            }
            if (seen.has(head)) continue
            seen.add(head)
            for (const dep of changes.get(head) ?? []) heads.push(dep)
          }
        }
      }
      if (found) {
        if (pending.get(scope(at))?.version === receipt.version) pending.delete(scope(at))
        return {kind: 'published', version: receipt.version}
      }
    }
  } catch {
    // A failed read or unindexed version is not evidence of a failed write.
  }
  return {kind: 'uncertain', receipt}
}

/** Publish a validated definition overlay. Validate the full draft (schemas, config names,
 * index.ts default export) before calling. Only `published`/`unchanged` can clear the draft.
 * `remember` optionally persists a nonsecret receipt before any upload, for restart recovery. */
export async function publishToolDefinition(
  target: ToolPublishTarget,
  draft: {baseVersion: string; edits: ToolDefinitionEdits},
  store: SecretStore,
  nowMs: number,
  remember?: (receipt: ToolPublishReceipt) => Promise<void>,
): Promise<ToolPublishResult> {
  const at = targetOf(target)
  const id = scope(at)
  if (posting.has(id)) throw new Error('The tool publication is already in progress.')
  const previous = pending.get(id)
  if (previous) {
    if (previous.signerUid !== at.signerUid) throw new Error('A tool publication is still awaiting confirmation.')
    return {kind: 'uncertain', receipt: previous}
  }
  if (!draft.baseVersion || !Number.isSafeInteger(nowMs) || nowMs <= 0)
    throw new Error('Invalid tool draft base or clock.')
  posting.add(id)
  try {
    localKey(store, at)
    const {attrs, blobs} = buildEdits(draft.edits)
    const doc = await liveTool(at)
    const stale = (version: string) => ({kind: 'stale', latestVersion: version}) as const
    if (checkToolDraftBase(draft, doc.version) === 'stale') return stale(doc.version)
    const history = await api(at.server, 'ListChanges', {targetId: at.toolId})
    if (typeof history?.latestVersion !== 'string' || !history.latestVersion)
      throw new Error('The tool history could not be verified.')
    const historyBase = checkToolDraftBase(draft, history.latestVersion)
    if (historyBase === 'stale') return stale(history.latestVersion)
    const base = previousProfile({...doc, version: history?.latestVersion}, history)
    let timestampMs = nowMs
    const heads = new Set(base.version.split('.'))
    for (const change of history.changes) {
      if (!heads.has(change.id)) continue
      const time = Date.parse(change.createTime)
      if (!Number.isFinite(time)) throw new Error('The tool history is incomplete. Reopen the live tool.')
      timestampMs = Math.max(timestampMs, time + 1)
    }
    const capability = await writeAccess(at)
    const current = await liveTool(at)
    if (current.genesis !== base.genesis || checkToolDraftBase(draft, current.version) !== 'current')
      return stale(current.version)
    const key = localKey(store, at)
    const changed = attrs.filter(({key: [name], value}) => (current.metadata[name!] ?? null) !== value)
    if (!changed.length) return {kind: 'unchanged', version: current.version}
    const signer = {
      principal: principalFromEd25519(key.publicKey),
      sign: async (bytes: Uint8Array) => {
        await yieldCryptoTurn()
        return key.sign(bytes)
      },
    }
    const {unsignedBytes} = createChangeOps({
      ops: [{type: 'SetAttributes', attrs: changed}],
      timestampMs,
      genesisCid: CID.parse(base.genesis),
      deps: [...heads].map((h) => CID.parse(h)),
      depth: base.depth + 1,
    })
    const change = await createChange(unsignedBytes, signer)
    const version = change.cid.toString()
    const ref = await createVersionRef(
      {
        space: at.uid,
        path: at.path,
        version,
        genesis: base.genesis,
        generation: base.generation,
        timestampMs,
        capability,
      },
      signer,
    )
    const receipt = {server: at.server, toolId: at.toolId, signerUid: at.signerUid, genesis: base.genesis, version}
    const extras = new Map<string | undefined, Blob>()
    for (const {
      key: [name],
    } of changed) {
      for (const blob of blobs.get(name!) ?? []) extras.set(blob.cid, blob)
    }
    const batch = [...extras.values(), {cid: version, data: change.bytes}, ...ref.blobs]
    const body = encode({blobs: batch.map(({cid, data}) => (cid ? {cid, data} : {data}))})
    // No conditional publish exists: compare again after async signing, before the one upload.
    const beforeSend = await liveTool(at)
    if (beforeSend.genesis !== base.genesis || checkToolDraftBase(draft, beforeSend.version) !== 'current')
      return stale(beforeSend.version)
    await remember?.(receipt)
    pending.set(id, receipt)
    try {
      await fetch(`${at.server}/api/PublishBlobs`, {
        method: 'POST',
        headers: {'Content-Type': 'application/cbor', Accept: 'application/json'},
        body,
        exactTimeout: 15000,
      } as any)
    } catch {
      // A lost reply can follow a committed write. Never build or send a second version.
    }
    return checkToolPublication(receipt)
  } finally {
    posting.delete(id)
  }
}
