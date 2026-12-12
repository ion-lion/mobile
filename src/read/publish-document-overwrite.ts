import {sha256} from '@noble/hashes/sha2.js'
import {base64urlnopad} from '@scure/base'
import {CID} from 'multiformats/cid'
import {cidFromBytes} from '../crypto/blob'
import {decode, encode} from '../crypto/cbor'
import {createChange} from '../crypto/change'
import {principalToString, yieldCryptoTurn} from '../crypto/primitives'
import {createVersionRef} from '../crypto/ref'
import {toPrincipalSigner, type AnySigner} from '../crypto/signer'
import type {HMBlockNode} from '../crypto/types'
import {childAddress} from './create-document'
import {importAction, importPost, seedOrigin, type ImportPost} from './import-api'
import type {ImportTarget, PlannedImport} from './import-plan'
import {decodeEnvelope} from './superjson'

export class OverwriteConflict extends Error {
  constructor() { super('This document changed since preview. Review the remaining documents and confirm again.') }
}

type Operation = {op:
  | {case: 'setMetadata'; value: {key: string; value: string}}
  | {case: 'deleteBlock'; value: string}
  | {case: 'replaceBlock'; value: HMBlockNode['block']}
  | {case: 'moveBlock'; value: {blockId: string; parent: string; leftSibling: string}}
}

function replacement(base: string, title: string, incoming: readonly HMBlockNode[], current: unknown, detached: unknown) {
  const used = new Set<string>()
  function collect(nodes: unknown): string[] {
    if (!Array.isArray(nodes)) throw new Error('The server did not return the existing document body.')
    return nodes.map(({block, children}) => {
      if (typeof block?.id !== 'string' || !block.id || used.has(block.id)) throw new Error('Invalid existing block IDs.')
      used.add(block.id)
      if (children != null) collect(children)
      return block.id
    })
  }
  const roots = collect(current)
  if (detached && typeof detached === 'object') for (const id of Object.keys(detached)) used.add(id)
  const changes: Operation[] = [{op: {case: 'setMetadata', value: {key: 'name', value: title}}}]
  // The daemon moves a deleted root and its subtree to trash. Keep new blocks
  // distinct from the old ones so a reused parser ID cannot resurrect a subtree.
  for (const id of roots) changes.push({op: {case: 'deleteBlock', value: id}})
  const utf8 = new TextEncoder()
  const incomingIds = new Set<string>()
  function append(nodes: readonly HMBlockNode[], parent: string) {
    let leftSibling = ''
    for (const {block, children} of nodes) {
      if (!block.id || incomingIds.has(block.id)) throw new Error('Invalid imported block IDs.')
      incomingIds.add(block.id)
      // Namespace every parser ID by the previewed version, including IDs from
      // older trash that the current Resource response may no longer expose.
      let attempt = 0
      let id: string
      do { id = base64urlnopad.encode(sha256(utf8.encode(`${base}:${block.id}:${attempt++}`))).slice(0, 8) }
      while (used.has(id))
      used.add(id)
      changes.push({op: {case: 'replaceBlock', value: {...block, id}}},
        {op: {case: 'moveBlock', value: {blockId: id, parent, leftSibling}}})
      if (children?.length) append(children, id)
      leftSibling = id
    }
  }
  append(incoming, '')
  return changes
}

/** Prepare against the previewed heads only, then bind those same heads into the signed Change. */
export async function prepareDocumentOverwrite(target: ImportTarget, entry: PlannedImport, document: {account?: unknown; path?: unknown; version?: unknown; genesis: string;
      generationInfo?: {genesis?: unknown; generation?: unknown}; visibility?: unknown; content?: unknown; detachedBlocks?: unknown} | undefined,
    capability: string | undefined, signer: AnySigner, post: ImportPost) {
  const origin = seedOrigin(target.server)
  const path = `/${entry.destination.join('/')}`
  const expectedVersion = entry.expectedVersion
  if (!expectedVersion || document?.account !== target.account || document.path !== path || document.version !== expectedVersion)
    throw new OverwriteConflict()
  const heads = expectedVersion.split('.').map((id) => CID.parse(id).toString())
  if (new Set(heads).size !== heads.length || heads.sort().join('.') !== expectedVersion)
    throw new Error('Invalid expected document version.')
  const genesis = CID.parse(document.genesis).toString()
  const rawGeneration = document.generationInfo?.generation
  if (document.generationInfo?.genesis !== genesis || (typeof rawGeneration !== 'bigint' && typeof rawGeneration !== 'number'))
    throw new Error('Invalid document generation.')
  const generation = Number(rawGeneration)
  if (!Number.isSafeInteger(generation) || generation < 0) throw new Error('Invalid document generation.')
  if (document.visibility !== 'DEFAULT' && document.visibility !== 'PUBLIC') throw new Error('This document cannot be overwritten.')
  if (target.signer !== target.account && !capability) throw new Error('A writer capability is required for this space.')
  if (capability) CID.parse(capability)
  const title = entry.title.trim()
  if (!title) throw new Error('Enter a title.')
  const key = await toPrincipalSigner(signer)
  if (principalToString(key.principal) !== target.signer) throw new Error('The signing identity has changed.')
  const isPublic = document.visibility === 'PUBLIC'
  const prepared = await importAction(origin, 'PrepareDocumentChange', {account: target.account, path, baseVersion: expectedVersion,
    changes: replacement(expectedVersion, title, entry.blocks, document.content, document.detachedBlocks), ...(capability ? {capability} : {}),
    visibility: isPublic ? 3 : 0}, post)
  if (!(prepared?.unsignedChange instanceof Uint8Array)) throw new Error('The server did not prepare the overwrite.')
  const unsigned = decode<{type: string; genesis?: CID; deps?: CID[]; depth?: number; ts?: number | bigint}>(prepared.unsignedChange)
  const timestampMs = Number(unsigned?.ts)
  if (unsigned?.type !== 'Change' || CID.asCID(unsigned.genesis)?.toString() !== genesis ||
      !Number.isSafeInteger(unsigned.depth) || unsigned.depth! <= 0 ||
      !Array.isArray(unsigned.deps) || unsigned.deps.length !== heads.length ||
      unsigned.deps.map((id) => CID.asCID(id)?.toString()).sort().join('.') !== expectedVersion ||
      (typeof unsigned.ts !== 'number' && typeof unsigned.ts !== 'bigint') || !Number.isSafeInteger(timestampMs) || timestampMs <= 0)
    throw new Error('The prepared Change does not match the previewed document version.')
  await yieldCryptoTurn()
  const change = await createChange(prepared.unsignedChange, key)
  const version = change.cid.toString()
  await yieldCryptoTurn()
  const ref = await createVersionRef({space: target.account, path, genesis, generation, version, capability,
    visibility: isPublic ? 'Public' : undefined, timestampMs}, key)
  const refBytes = ref.blobs[0]!.data
  const refCid = cidFromBytes(refBytes).toString()
  const body = encode({expectedVersion, blobs: [{cid: version, data: change.bytes}, {cid: refCid, data: refBytes}]})
  return {address: childAddress({account: target.account, path: [...entry.destination]}), version,
    async submit(send: ImportPost = post) {
      const response = await importPost(send, `${origin}/api/PublishDocumentOverwrite`, body)
      if (response.status === 409) throw new OverwriteConflict()
      if (!response.ok) throw new Error(`Overwrite failed (HTTP ${response.status}).`)
      const cids = decodeEnvelope(await response.json())?.cids
      if (!Array.isArray(cids) || cids.length !== 2 || cids[0] !== version || cids[1] !== refCid)
        throw new Error('The server did not confirm this overwrite. Retry the same request.')
    },
  }
}
