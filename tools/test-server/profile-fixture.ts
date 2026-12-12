import {base58btc} from 'multiformats/bases/base58'
import {cidFromBytes, verifyBlob} from '../../src/crypto/blob'
import {decode, encode} from '../../src/crypto/cbor'
import {createChange, createChangeOps, createHomeGenesisChange, createVersionRef, keyPairFromMnemonic, signerFromKeyPair} from '../../src/crypto/index'

// Only the public vector identity's home, with a single generation and a linear change history.
export const profileFixtureMnemonic = 'legal winner thank year wave sausage worth useful legal winner thank yellow'
export const profileAccount = 'z6MkhMSRCyK9KkAzTmzTKSfuNMaEuYZUJacWmbqiHYkCQgSW'
const home = `hm://${profileAccount}`
const generation = 1
type ProfileMetadata = {name: string; summary: string} & Partial<Record<'seedExperimentalLogo' | 'icon' | 'cover', string>>
type FixtureBlock = {id: string; type: 'Paragraph'; text: string}
let profile: {chain: string[]; metadata: ProfileMetadata; history: ProfileMetadata[]; content: {block: FixtureBlock}[]} | null = null
export const identityFixtureBlock: FixtureBlock = {id: 'homebody', type: 'Paragraph', text: 'This home page body stays unchanged.'}
const api = (json: unknown) => Response.json({json})

function readProfileFixture(url: URL): Response | null {
  const id = url.searchParams.get('id')
  const version = profile?.chain.at(-1)
  if (url.pathname === '/api/Account' && id === profileAccount) {
    if (!profile) return api({type: 'account-not-found'})
    return api({type: 'account', id: {uid: profileAccount, version}, metadata: profile.metadata})
  }
  if (id === home && profile && (url.pathname === '/api/ResourceMetadata' || url.pathname === '/api/DocumentInfo')) {
    return api({type: 'document', id: {uid: profileAccount, version}, metadata: profile.metadata})
  }
  if (url.pathname === '/api/Resource' && (id === home || id?.startsWith(`${home}?v=`))) {
    if (!profile) return api({type: 'not-found'})
    const requested = id === home ? version : id?.slice(home.length + 3)
    const revision = profile.chain.indexOf(requested ?? '')
    if (revision < 1) return api({type: 'not-found'})
    return api({type: 'document', document: {
      account: profileAccount, path: '', metadata: profile.history[revision - 1], genesis: profile.chain[0], version: requested,
      generationInfo: {generation: String(generation)}, authors: [profileAccount], content: profile.content,
    }})
  }
  if (url.pathname === '/api/ListChanges' && url.searchParams.get('targetId') === home) {
    const changes = (profile?.chain ?? []).map((id, i, chain) => ({id, deps: i ? [chain[i - 1]!] : []}))
    return api({latestVersion: version ?? '', changes})
  }
  return null
}

function profileMetadata(change: Record<string, any>, previous?: ProfileMetadata): ProfileMetadata | null {
  const metadata: ProfileMetadata = {...(previous ?? {name: '', summary: ''})}
  const ops: unknown = change.body?.ops
  if (!Array.isArray(ops) || ops.length === 0 || change.body.opCount !== ops.length) return null
  for (const op of ops) {
    if (op?.type !== 'SetAttributes' || !Array.isArray(op.attrs) || op.attrs.length === 0) return null
    for (const attr of op.attrs) {
      if (!Array.isArray(attr?.key) || attr.key.length !== 1 || typeof attr.value !== 'string') return null
      const key: unknown = attr.key[0]
      if (key !== 'name' && key !== 'summary' && key !== 'seedExperimentalLogo' && key !== 'icon' && key !== 'cover') return null
      metadata[key] = attr.value
    }
  }
  return metadata
}

function pointsOnlyTo(links: unknown, cid: string) {
  return Array.isArray(links) && links.length === 1 && String(links[0]) === cid
}

/** Consume this home's Change/Ref envelope only. Other writes still belong to the other local fixtures. */
async function publishProfileFixture(req: Request, seedBody = false): Promise<Response | null> {
  const conflict = (error: string) => Response.json({error}, {status: 409})
  try {
    const {blobs} = decode<{blobs: {data: Uint8Array}[]}>(new Uint8Array(await req.arrayBuffer()))
    const entries = blobs.map(({data}) => ({data, blob: decode<Record<string, any>>(data)}))
    const ref = entries.find(({blob}) => blob.type === 'Ref')?.blob
    if (!ref || ref.path || base58btc.encode(ref.space ?? ref.signer) !== profileAccount) return null
    if (!entries.every(({data, blob}) => base58btc.encode(blob.signer) === profileAccount && verifyBlob(data)))
      return conflict('Expected blobs signed by the fixture account')

    const genesis = entries.find(({blob}) => blob.type === 'Change' && !blob.body)
    const change = entries.find(({blob}) => blob.type === 'Change' && blob.body)
    if (!change || entries.length !== (profile ? 2 : 3)) return conflict('Unexpected profile publish envelope')
    let chain = profile?.chain
    if (!chain) {
      if (!genesis || genesis.blob.ts !== 0 || genesis.blob.deps || genesis.blob.genesis)
        return conflict('Expected the initial home genesis')
      chain = [cidFromBytes(genesis.data).toString()]
    }
    const version = cidFromBytes(change.data).toString()
    const {deps, depth} = change.blob
    if (String(change.blob.genesis) !== chain[0] || !pointsOnlyTo(deps, chain.at(-1)!) || depth !== chain.length)
      return conflict('Change must extend the current profile head')
    if (ref.generation !== generation || String(ref.genesisBlob) !== chain[0] || !pointsOnlyTo(ref.heads, version))
      return conflict('Ref must point to the new profile head in the same generation')
    const body = change.blob.body
    let content = profile?.content ?? []
    let metadata = profileMetadata(change.blob, profile?.metadata)
    if (seedBody && !profile) {
      const [place, replace, ...ops] = body.ops
      if (place?.type !== 'MoveBlocks' || place.parent !== '' || JSON.stringify(place.blocks) !== JSON.stringify([identityFixtureBlock.id]) ||
          replace?.type !== 'ReplaceBlock' || Object.keys(replace.block ?? {}).length !== 3 ||
          replace.block.id !== identityFixtureBlock.id || replace.block.type !== identityFixtureBlock.type ||
          replace.block.text !== identityFixtureBlock.text || body.opCount !== body.ops.length)
        return conflict('Invalid signed identity fixture body')
      metadata = profileMetadata({body: {ops, opCount: ops.length}})
      content = [{block: replace.block}]
    }
    if (!metadata?.name) return conflict('Expected a metadata-only change with a profile name')
    profile = {chain: [...chain, version], metadata, history: [...(profile?.history ?? []), metadata], content}
    return api({})
  } catch {
    return null
  }
}

/** Start the native story at a genuinely signed, nonempty home. No network calls. */
export async function seedSpaceIdentityFixture(): Promise<string> {
  profile = null
  const signer = signerFromKeyPair(keyPairFromMnemonic(profileFixtureMnemonic))
  const genesis = await createHomeGenesisChange(signer)
  const timestampMs = 1767225600000
  const {unsignedBytes} = createChangeOps({genesisCid: genesis.cid, deps: [genesis.cid], depth: 1, timestampMs, ops: [
    {type: 'MoveBlocks', blocks: [identityFixtureBlock.id], parent: ''},
    {type: 'ReplaceBlock', block: identityFixtureBlock},
    {type: 'SetAttributes', attrs: [{key: ['name'], value: 'Identity fixture before'}, {key: ['summary'], value: 'Keep this summary.'}]},
  ]})
  const change = await createChange(unsignedBytes, signer)
  const version = change.cid.toString()
  const ref = await createVersionRef({space: profileAccount, path: '', genesis: genesis.cid.toString(), version, generation, timestampMs}, signer)
  const blobs = [genesis, change].map(blob => ({cid: blob.cid.toString(), data: blob.bytes})).concat(ref.blobs)
  const response = await publishProfileFixture(new Request('http://127.0.0.1/api/PublishBlobs', {method: 'POST', body: encode({blobs})}), true)
  if (!response?.ok) throw new Error(`Could not seed identity fixture: ${await response?.text()}`)
  return version
}

export async function handleProfileFixture(req: Request, url: URL): Promise<Response | null> {
  if (req.method === 'GET') return readProfileFixture(url)
  if (req.method !== 'POST') return null
  switch (url.pathname) {
    case '/profile-fixture/reset':
      profile = null
      return Response.json({ok: true})
    case '/profile-fixture/assert-updated': {
      // Genesis -> first publish -> retried update. Only validated publishes advance this chain.
      const ok = profile?.chain.length === 3
      return Response.json({ok}, {status: ok ? 200 : 409})
    }
    case '/api/PublishBlobs':
      return publishProfileFixture(req.clone())
    default:
      return null
  }
}
