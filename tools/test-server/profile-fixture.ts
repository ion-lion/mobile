import {base58btc} from 'multiformats/bases/base58'
import {cidFromBytes, verifyBlob} from '../../src/crypto/blob'
import {decode} from '../../src/crypto/cbor'

// Only the public vector identity's home, with a single generation and a linear change history.
export const profileAccount = 'z6MkhMSRCyK9KkAzTmzTKSfuNMaEuYZUJacWmbqiHYkCQgSW'
const home = `hm://${profileAccount}`
const generation = 1
let profile: {chain: string[]; metadata: {name: string; summary: string}} | null = null
const api = (json: unknown) => Response.json({json})

function readProfileFixture(url: URL): Response | null {
  const id = url.searchParams.get('id')
  const version = profile?.chain.at(-1)
  if (url.pathname === '/api/Account' && id === profileAccount) {
    if (!profile) return api({type: 'account-not-found'})
    return api({type: 'account', id: {uid: profileAccount, version}, metadata: profile.metadata})
  }
  if (url.pathname === '/api/Resource' && id === home) {
    if (!profile) return api({type: 'not-found'})
    return api({type: 'document', document: {
      account: profileAccount, path: '', metadata: profile.metadata, genesis: profile.chain[0], version,
      generationInfo: {generation: String(generation)}, authors: [profileAccount], content: [],
    }})
  }
  if (url.pathname === '/api/ListChanges' && url.searchParams.get('targetId') === home) {
    const changes = (profile?.chain ?? []).map((id, i, chain) => ({id, deps: i ? [chain[i - 1]!] : []}))
    return api({latestVersion: version ?? '', changes})
  }
  return null
}

function profileMetadata(change: Record<string, any>) {
  const metadata = {name: '', summary: ''}
  for (const op of change.body?.ops ?? []) {
    for (const attr of op.type === 'SetAttributes' ? op.attrs : []) {
      const key: unknown = attr.key[0]
      if (attr.key.length === 1 && (key === 'name' || key === 'summary') && typeof attr.value === 'string')
        metadata[key] = attr.value
    }
  }
  return metadata
}

function pointsOnlyTo(links: unknown, cid: string) {
  return Array.isArray(links) && links.length === 1 && String(links[0]) === cid
}

/** Consume this home's Change/Ref envelope only. Other writes still belong to the other local fixtures. */
async function publishProfileFixture(req: Request): Promise<Response | null> {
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
    const metadata = profileMetadata(change.blob)
    if (!metadata.name) return conflict('Expected a profile name')
    profile = {chain: [...chain, version], metadata}
    return api({})
  } catch {
    return null
  }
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
