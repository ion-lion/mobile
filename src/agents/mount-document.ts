import {CID} from 'multiformats/cid'
import {encode} from '../crypto/cbor'
import {
  createChange,
  createChangeOps,
  createTombstoneRef,
  createVersionRef,
  type AnySigner,
  type HMPublishBlobsInput,
} from '../crypto/index'
import {previousProfile} from '../profile/load'
import {parseSeedAddress} from '../read/address'
import {runtimeUrl} from '../read/agent'
import {api} from '../read/client'

/** Only a canonical, versionless, non-home account document can be managed. */
export function mountPath(id: string, account: string): string {
  const p = parseSeedAddress(id)
  if (
    p.kind !== 'seed' ||
    p.source.kind !== 'account' ||
    p.source.uid !== account ||
    (p.target.kind !== 'publication' && p.target.kind !== 'resource') ||
    !p.target.path.length ||
    id !== `hm://${account}/${p.target.path.map(encodeURIComponent).join('/')}`
  )
    return ''
  return '/' + p.target.path.join('/')
}

export type Target = {base: string; account: string; id: string; path: string; server: string}
export function resource(t: Target) {
  return api(t.server, 'Resource', {id: t.id}, true)
}
export function exactId(t: Target, id: any): boolean {
  return (
    id?.uid === t.account &&
    Array.isArray(id.path) &&
    JSON.stringify(id.path) === JSON.stringify(t.path.slice(1).split('/')) &&
    !id.version &&
    !id.blockRef &&
    !id.blockRange &&
    (id.id === undefined || id.id === t.id)
  )
}

export async function readMount(t: Target) {
  const r = await resource(t)
  const d = r?.document
  if (
    r?.type !== 'document' ||
    !exactId(t, r.id) ||
    d?.account !== t.account ||
    d.path !== t.path ||
    d.metadata?.type !== 'hm://hyper.media/agent' ||
    runtimeUrl(d.metadata.agentServerUrl) !== t.base
  )
    throw new Error('This address no longer confirms the same mounted agent.')
  const g = d.generationInfo?.generation
  const generation = Number(g)
  if (
    !['string', 'bigint', 'number'].includes(typeof g) ||
    !/^\d+$/.test(String(g)) ||
    !Number.isSafeInteger(generation) ||
    typeof d.genesis !== 'string' || !d.genesis ||
    typeof d.version !== 'string' || !d.version ||
    (d.generationInfo.genesis && d.generationInfo.genesis !== d.genesis)
  )
    throw new Error('Could not verify the mounted document version.')
  // Do not turn a private or unknown visibility into a public Ref.
  if (d.visibility !== 'PUBLIC' && d.visibility !== 'PRIVATE') throw new Error('Could not verify document visibility.')
  return {
    genesis: String(d.genesis),
    generation,
    version: String(d.version),
    visibility: d.visibility === 'PRIVATE' ? 'Private' : '',
    title: typeof d.metadata.name === 'string' ? d.metadata.name : '',
  }
}
export type Mount = Awaited<ReturnType<typeof readMount>>

export async function prepareMountWrite(t: Target, doc: Mount, signer: AnySigner, timestampMs: number, name?: string) {
  const ref = {space: t.account, path: t.path, timestampMs, ...doc}
  if (name === undefined) return createTombstoneRef(ref, signer)
  const history = await api(t.server, 'ListChanges', {targetId: t.id}, true)
  const {depth} = previousProfile({...doc, generationInfo: {generation: doc.generation}}, history)
  const {unsignedBytes} = createChangeOps({
    genesisCid: CID.parse(doc.genesis),
    deps: doc.version.split('.').map((h) => CID.parse(h)),
    depth: depth + 1,
    timestampMs,
    ops: [{type: 'SetAttributes', attrs: [{key: ['name'], value: name}]}],
  })
  const change = await createChange(unsignedBytes, signer)
  const version = change.cid.toString()
  const pointer = await createVersionRef({...ref, version}, signer)
  return {blobs: [{data: change.bytes, cid: version}, ...pointer.blobs]}
}

export async function publishMount(t: Target, input: HMPublishBlobsInput) {
  const response = await fetch(`${t.server}/api/PublishBlobs`, {
    method: 'POST',
    redirect: 'error',
    headers: {'Content-Type': 'application/cbor', Accept: 'application/json'},
    body: encode(input) as BodyInit,
    exactTimeout: 15000,
  } as RequestInit)
  if (!response.ok) throw new Error(`The document server returned HTTP ${response.status}.`)
}
