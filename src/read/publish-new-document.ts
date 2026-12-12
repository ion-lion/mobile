import {CID} from 'multiformats/cid'
import {cidFromBytes} from '../crypto/blob'
import {encode} from '../crypto/cbor'
import {createChange, createChangeOps, type DocumentOperation} from '../crypto/change'
import {principalToString, yieldCryptoTurn} from '../crypto/primitives'
import {createVersionRef} from '../crypto/ref'
import {toPrincipalSigner, type AnySigner} from '../crypto/signer'
import {parseSeedAddress} from './address'
import {childAddress, childDestination, collectionQueryBlock, type ChildDestination, type ChildKind} from './create-document'
import {decodeEnvelope} from './superjson'

import type {HMBlockNode} from '../crypto/types'

function appendBody(ops: DocumentOperation[], nodes: readonly HMBlockNode[]) {
  const ids = new Set<string>()
  const groups: {nodes: readonly HMBlockNode[]; parent: string}[] = [{nodes, parent: ''}]
  for (const {nodes: siblings, parent} of groups) {
    if (!siblings.length) continue
    const blocks: string[] = []
    for (const {block, children} of siblings) {
      const {id, type, text, link, annotations, attributes} = block
      if (!id || ids.has(id)) throw new Error('The imported document contains invalid block IDs.')
      ids.add(id)
      blocks.push(id)
      ops.push({type: 'ReplaceBlock', block: {...attributes, id, type,
        ...(text !== undefined ? {text} : {}), ...(link !== undefined ? {link} : {}),
        ...(annotations?.length ? {annotations} : {}),
      }})
      if (children?.length) groups.push({nodes: children, parent: id})
    }
    // New siblings have no predecessor outside their group. Move as one ordered run.
    ops.push({type: 'MoveBlocks', blocks, parent})
  }
}

export type NewDocumentInput = {
  imported?: {path: readonly string[]; blocks: readonly HMBlockNode[]}
  server: string
  signerAccount: string
  parent: ChildDestination
  title: string
  manualSegment: string | null
  kind: ChildKind
  summary?: string
  // Already uploaded, never local draft file paths.
  icon?: string | null
  cover?: string | null
  capability?: string
  timestampMs: number
}

export class ChildAddressTaken extends Error {
  constructor() { super('This address is already taken.') }
}

type Post = (url: string, init: RequestInit & {exactTimeout: number}) => Promise<Response>

async function submit(url: string, body: Uint8Array, expected: string[], post: Post) {
  const response = await post(url, {
    method: 'POST', redirect: 'error', exactTimeout: 15000,
    headers: {'Content-Type': 'application/cbor', Accept: 'application/json'},
    body: new Uint8Array(body),
  })
  if (response.status === 409) throw new ChildAddressTaken()
  if (!response.ok) {
    const detail = await response.json().catch(() => null)
    const reason = typeof detail?.error === 'string' ? `: ${detail.error.slice(0, 240)}` : '.'
    throw new Error(`Publish failed (HTTP ${response.status})${reason}`)
  }
  const cids = decodeEnvelope(await response.json())?.cids
  if (!Array.isArray(cids) || cids.length !== expected.length || !expected.every((cid, i) => cids[i] === cid)) {
    throw new Error('The server did not confirm this publish. Retry the same request.')
  }
}

/** Sign once after preflight. Keep the returned handle on ambiguous errors; its submit never re-signs. */
export async function prepareNewDocument(input: NewDocumentInput, signer: AnySigner) {
  const {kind, capability, timestampMs, signerAccount} = input
  const name = input.title.trim()
  if (!name) throw new Error('Enter a title.')
  if (kind !== 'document' && kind !== 'collection') throw new Error('Unsupported document kind.')
  if (!Number.isSafeInteger(timestampMs) || timestampMs <= 0) throw new Error('Invalid publish time.')
  let destination = childDestination(input.parent, name, input.manualSegment)
  if (input.imported) {
    if (kind !== 'document' || !input.imported.path.length) throw new Error('Invalid imported document.')
    destination = input.parent
    for (const segment of input.imported.path) {
      destination = childDestination(destination, name, segment)
      if (!destination) break
    }
  }
  if (!destination) throw new Error('Invalid child address.')
  const address = childAddress(destination)
  const parsed = parseSeedAddress(address)
  if (parsed.kind !== 'seed' || parsed.source.kind !== 'account' || parsed.source.uid !== destination.account ||
      (parsed.target.kind !== 'publication' && parsed.target.kind !== 'resource')) throw new Error('Invalid child address.')
  const space = destination.account
  const path = '/' + destination.path.join('/')
  const server = new URL(input.server)
  if (!['http:', 'https:'].includes(server.protocol) || server.username || server.password ||
      server.pathname !== '/' || server.search || server.hash) throw new Error('Expected a server origin.')
  const endpoint = `${server.origin}/api/PublishNewDocument`
  if (space !== signerAccount && !capability) throw new Error('A writer capability is required for this space.')
  if (capability) CID.parse(capability)

  const ops: DocumentOperation[] = []
  const set = (key: string, value: string) => ops.push({type: 'SetAttributes', attrs: [{key: [key], value}]})
  set('name', name)
  if (input.summary?.trim()) set('summary', input.summary.trim())
  for (const key of ['icon', 'cover'] as const) {
    const uri = input[key]
    if (!uri) continue
    if (!uri.startsWith('ipfs://')) throw new Error(`Upload the ${key} before publishing.`)
    CID.parse(uri.slice('ipfs://'.length))
    set(key, uri)
  }
  if (kind === 'collection') {
    const {id, type, attributes} = collectionQueryBlock('children', destination)
    // Native ReplaceBlock inlines attributes; only the read/protobuf shape nests them.
    ops.push({type: 'ReplaceBlock', block: {id, type, ...attributes}}, {type: 'MoveBlocks', blocks: [id], parent: ''})
  }
  if (input.imported) appendBody(ops, input.imported.blocks)
  const key = await toPrincipalSigner(signer)
  if (principalToString(key.principal) !== signerAccount) throw new Error('The signing identity has changed.')
  await yieldCryptoTurn()
  const change = await createChange(createChangeOps({ops, timestampMs}).unsignedBytes, key)
  const version = change.cid.toString()
  await yieldCryptoTurn()
  const ref = await createVersionRef({space, path, genesis: version, version, generation: timestampMs, capability, visibility: 'Public', timestampMs}, key)
  const refBytes = ref.blobs[0]!.data
  const refCid = cidFromBytes(refBytes).toString()
  const body = encode({blobs: [{cid: version, data: change.bytes}, {cid: refCid, data: refBytes}]})
  return {address, version, submit: (post: Post = fetch) => submit(endpoint, body, [version, refCid], post)}
}
