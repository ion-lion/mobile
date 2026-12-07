import {afterEach, expect, test} from 'bun:test'
import {base58btc} from 'multiformats/bases/base58'
import {CID} from 'multiformats/cid'
import {cidFromBytes, createChange, createChangeOps, keyPairFromMnemonic, signerFromKeyPair, verifyBlob} from '../../crypto'
import {decode, encode} from '../../crypto/cbor'
import type {AttributeEdit} from '../../crypto/document-attributes'
import {saveKey, type SecretStore} from '../../identity'
import {loadDocumentAttributes, saveDocumentAttributes} from '../document-attributes'

const server = 'https://attributes.test'
const owner = keyPairFromMnemonic('legal winner thank year wave sausage worth useful legal winner thank yellow')
const writer = keyPairFromMnemonic(
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
)
const account = owner.accountId
const path = '/team/note'
const targetId = `hm://${account}${path}`
const generation = 7
const start = 1700000000000
const capabilityId = String(cidFromBytes(encode({type: 'Capability', delegate: writer.accountId})))
const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

const initial = {name: 'Original', summary: 'Original summary', extra: {track: 'Original track', rank: 0}}
const edit: AttributeEdit[] = [{key: ['extra', 'track'], value: 'Local track'}]
const setAttributes = (edits: AttributeEdit[]) => edits.map((attr) => ({type: 'SetAttributes' as const, attrs: [attr]}))
const current = () => true

function localStore(pair: typeof owner): SecretStore {
  const values = new Map<string, string>()
  const store = {
    get: (key: string) => values.get(key) ?? null,
    set: (key: string, value: string) => {
      values.set(key, value)
    },
    forget: (key: string) => {
      values.delete(key)
    },
  }
  saveKey(store, pair, 'Test signer', start)
  return store
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return {promise, resolve}
}

// Only HTTP and keychain storage are fake. This node keeps a signed Change DAG and
// derives its Resource metadata from the operations actually sent in PublishBlobs.
async function fixture(pair = owner) {
  const signer = signerFromKeyPair(owner)
  const genesis = await createChange(createChangeOps({
    timestampMs: start,
    ops: [
      ...setAttributes([
        {key: ['name'], value: initial.name},
        {key: ['summary'], value: initial.summary},
        {key: ['extra', 'track'], value: initial.extra.track},
        {key: ['extra', 'rank'], value: initial.extra.rank},
      ]),
      {type: 'ReplaceBlock', block: {id: 'body', type: 'Paragraph', text: 'Keep this body'}},
    ],
  }).unsignedBytes, signer)
  type ChangeRow = {id: string; deps: string[]; createTime: string; author: string}
  const genesisId = String(genesis.cid)
  const history = new Map<string, ChangeRow>([[genesisId, {
    id: genesisId, deps: [], author: account, createTime: new Date(start).toISOString(),
  }]])
  const depths = new Map([[genesisId, 0]])
  const store = localStore(pair)
  let heads = [genesisId]
  let metadata = structuredClone(initial)
  let time = start
  let postCount = 0
  let readsOffline = false
  let canDelegate = true
  let onResource: (id: string) => void | Promise<void> = () => {}

  type Link = {toString(): string}
  type Change = {
    type: 'Change'
    signer: Uint8Array
    genesis: Link
    depth: number
    deps: Link[]
    body: {ops: ReturnType<typeof setAttributes>}
  }
  type Ref = {
    type: 'Ref'
    signer: Uint8Array
    space?: Uint8Array
    path: string
    generation: number
    genesisBlob: Link
    heads: Link[]
    capability?: Link
  }
  type Post = {bytes: Uint8Array; version: string; change: Change; ref: Ref}
  const posts: Post[] = []

  function record(id: string, deps: string[], author: string, timestampMs: number) {
    history.set(id, {id, deps, author, createTime: new Date(timestampMs).toISOString()})
    depths.set(id, Math.max(...deps.map((dep) => depths.get(dep)!)) + 1)
  }

  function apply(edits: AttributeEdit[]) {
    const next = structuredClone(metadata)
    for (const {key, value} of edits) {
      let at = next as Record<string, any>
      for (const segment of key.slice(0, -1)) at = at[segment]
      if (value === null) delete at[key.at(-1)!]
      else at[key.at(-1)!] = value
    }
    metadata = next
  }

  async function advance(edits: AttributeEdit[], deps = heads, keepHeads: string[] = []) {
    const timestampMs = ++time
    const change = await createChange(createChangeOps({
      timestampMs, genesisCid: genesis.cid, deps: deps.map((id) => CID.parse(id)),
      depth: Math.max(...deps.map((id) => depths.get(id)!)) + 1,
      ops: setAttributes(edits),
    }).unsignedBytes, signer)
    const id = String(change.cid)
    record(id, deps, account, timestampMs)
    heads = [...keepHeads, id].sort()
    apply(edits)
    return id
  }

  const json = (body: unknown) => Response.json({json: body})
  function accept(post: Post) {
    record(post.version, post.change.deps.map(String), pair.accountId, ++time)
    heads = [post.version]
    apply(post.change.body.ops.flatMap((op) => op.attrs))
    return json({})
  }
  let onPost: (post: Post) => Response | Promise<Response> = accept

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    expect(url.origin).toBe(server)
    if (url.pathname === '/api/PublishBlobs') {
      postCount++
      const request = input instanceof Request ? input : new Request(url, init)
      expect(request.method).toBe('POST')
      expect(request.headers.get('content-type')).toBe('application/cbor')
      const bytes = new Uint8Array(await request.arrayBuffer())
      const {blobs} = decode<{blobs: {data: Uint8Array; cid?: string}[]}>(bytes)
      expect(blobs).toHaveLength(2)
      const entries = blobs.map((blob) => ({...blob, decoded: decode<Change | Ref>(blob.data)}))
      for (const blob of entries) {
        expect(verifyBlob(blob.data)).toBe(true)
        expect(base58btc.encode(blob.decoded.signer)).toBe(pair.accountId)
      }
      const changeBlob = entries.find((blob) => blob.decoded.type === 'Change')!
      const change = changeBlob.decoded as Change
      const ref = entries.find((blob) => blob.decoded.type === 'Ref')!.decoded as Ref
      const version = String(cidFromBytes(changeBlob.data))
      expect(changeBlob.cid).toBe(version)
      expect(String(change.genesis)).toBe(genesisId)
      expect(String(ref.genesisBlob)).toBe(genesisId)
      expect(base58btc.encode(ref.space ?? ref.signer)).toBe(account)
      expect(ref.path).toBe(path)
      expect(ref.generation).toBe(generation)
      expect(ref.heads.map(String)).toEqual([version])
      if (pair === writer) expect(String(ref.capability)).toBe(capabilityId)
      const post = {bytes, version, change, ref}
      posts.push(post)
      return onPost(post)
    }
    if (readsOffline) return new Response('unavailable', {status: 503})
    if (url.pathname === '/api/Resource') {
      const id = url.searchParams.get('id')?.split('?')[0] ?? ''
      await onResource(id)
      if (id === `hm://${account}/team` || id === `hm://${account}`) return json({type: 'not-found'})
      expect(id).toBe(targetId)
      return json({type: 'document', document: {
        account, path, genesis: genesisId, generationInfo: {genesis: genesisId, generation},
        version: heads.join('.'), visibility: 'PUBLIC', metadata, authors: [account], content: [],
      }})
    }
    if (url.pathname === '/api/ListChanges') {
      return json({latestVersion: heads.join('.'), changes: [...history.values()].reverse()})
    }
    if (url.pathname === '/api/ListCapabilities') {
      return json({capabilities: canDelegate ? [{
        id: capabilityId, role: 'WRITER', account, delegate: writer.accountId, path: '/team', noRecursive: false,
      }] : []})
    }
    throw new Error(`Unexpected attributes request: ${url.pathname}`)
  }) as typeof fetch

  return {
    load: () => loadDocumentAttributes(server, account, path, null, pair.accountId),
    store, posts, genesisId, advance, accept,
    postCount: () => postCount,
    version: () => heads.join('.'),
    interceptPost: (hook: typeof onPost) => { onPost = hook },
    onResourceAfterKeyLookup(hook: () => void | Promise<void>) {
      const get = store.get
      let lookedUp = false
      store.get = (key) => {
        lookedUp = true
        return get(key)
      }
      onResource = (id) => {
        if (id !== targetId || !lookedUp) return
        onResource = () => {}
        return hook()
      }
    },
    setReadsOffline: (offline: boolean) => { readsOffline = offline },
    revoke: () => { canDelegate = false },
  }
}

// Force the first caller to see an uncertain outcome, even if it tries immediate confirmation.
function loseNextResponse(node: Awaited<ReturnType<typeof fixture>>, publish: boolean) {
  node.interceptPost((post) => {
    if (publish) node.accept(post)
    node.setReadsOffline(true)
    node.interceptPost(node.accept)
    throw new TypeError('connection lost during POST')
  })
}

test('rebases a touched field over its concurrent edit and leaves untouched fields alone', async () => {
  const node = await fixture()
  const session = await node.load()
  expect(session.canWrite).toBe(true)
  expect(session.documentVersion).toBe(node.genesisId)
  expect(session.metadata).toEqual(initial)

  const left = await node.advance([{key: ['extra', 'track'], value: 'Remote track'}])
  const deep = await node.advance([{key: ['summary'], value: 'Remote summary'}], [left])
  const right = await node.advance([{key: ['extra', 'rank'], value: 42}], [node.genesisId], [deep])
  const result = await saveDocumentAttributes(node.store, session, edit, current)

  expect(node.postCount()).toBe(1)
  const post = node.posts[0]!
  expect(post.change.deps.map(String).sort()).toEqual([deep, right].sort())
  expect(post.change.depth).toBe(3)
  expect(post.change.body.ops).toEqual(setAttributes(edit))
  expect(result).toMatchObject({
    version: post.version,
    concurrent: true,
    metadata: {name: initial.name, summary: 'Remote summary', extra: {track: 'Local track', rank: 42}},
  })
  expect(Number.isSafeInteger(result.versionNumber)).toBe(true)
})

test('uses the latest deps when an untouched sibling changes during signing', async () => {
  const node = await fixture()
  const session = await node.load()
  let remote: string | undefined
  node.onResourceAfterKeyLookup(async () => {
    remote = await node.advance([{key: ['extra', 'track'], value: 'Remote track'}])
  })
  const rank: AttributeEdit[] = [{key: ['extra', 'rank'], value: 5}]
  const result = await saveDocumentAttributes(node.store, session, rank, current)
  expect(node.postCount()).toBe(1)
  expect(remote).toBeDefined()
  expect(node.posts[0]!.change.deps.map(String)).toEqual([remote])
  expect(node.posts[0]!.change.body.ops).toEqual(setAttributes(rank))
  expect(result.metadata).toMatchObject({extra: {track: 'Remote track', rank: 5}})
})

test('reconciles a lost POST in current history before resending, even after a newer head changes the value', async () => {
  const node = await fixture()
  const session = await node.load()
  loseNextResponse(node, true)
  await expect(saveDocumentAttributes(node.store, session, edit, current)).rejects.toThrow()
  expect(node.postCount()).toBe(1)
  const sent = node.posts[0]!.version
  expect(node.version()).toBe(sent)
  const newer = await node.advance([{key: ['extra', 'track'], value: 'Changed after our save'}])
  node.setReadsOffline(false)

  const confirmed = await saveDocumentAttributes(node.store, session, edit, current)
  expect(node.postCount()).toBe(1)
  expect(confirmed.version).toBe(newer)
  expect(confirmed.metadata).toMatchObject({extra: {track: 'Changed after our save'}})
})

test('resends the exact signed request when confirmation finds no publish and the base is unchanged', async () => {
  const node = await fixture()
  const session = await node.load()
  loseNextResponse(node, false)
  await expect(saveDocumentAttributes(node.store, session, edit, current)).rejects.toThrow()
  expect(node.postCount()).toBe(1)
  expect(node.version()).toBe(node.genesisId)
  node.setReadsOffline(false)

  const result = await saveDocumentAttributes(node.store, session, edit, current)
  expect(node.postCount()).toBe(2)
  expect(node.posts[1]!.bytes).toEqual(node.posts[0]!.bytes)
  expect(result.version).toBe(node.posts[0]!.version)
  expect(result.metadata).toMatchObject({extra: {track: 'Local track'}})
})

test('does not replay an unconfirmed Change against advanced heads, even if the field matches', async () => {
  const node = await fixture()
  const session = await node.load()
  loseNextResponse(node, false)
  await expect(saveDocumentAttributes(node.store, session, edit, current)).rejects.toThrow()
  const advanced = await node.advance([...edit, {key: ['summary'], value: 'Remote summary'}])
  expect(advanced).not.toBe(node.posts[0]!.version)
  node.setReadsOffline(false)

  await expect(saveDocumentAttributes(node.store, session, edit, current)).rejects.toThrow()
  expect(node.postCount()).toBe(1)
  expect(node.version()).toBe(advanced)
})

test('pending bytes belong to the original session, not a fresh editor for the same document', async () => {
  const node = await fixture()
  const first = await node.load()
  loseNextResponse(node, false)
  await expect(saveDocumentAttributes(node.store, first, edit, current)).rejects.toThrow()
  node.setReadsOffline(false)
  const fresh = await node.load()
  const other: AttributeEdit[] = [{key: ['summary'], value: 'New editor summary'}]

  const result = await saveDocumentAttributes(node.store, fresh, other, current)
  expect(node.postCount()).toBe(2)
  expect(node.posts[1]!.change.body.ops).toEqual(setAttributes(other))
  expect(result.metadata).toMatchObject({summary: 'New editor summary', extra: initial.extra})
})

test('a second save cannot publish while a save is awaiting its POST on the same session', async () => {
  const node = await fixture()
  const session = await node.load()
  const posted = deferred()
  const release = deferred()
  node.interceptPost(async (post) => {
    node.interceptPost(node.accept)
    posted.resolve()
    await release.promise
    return node.accept(post)
  })
  const saving = saveDocumentAttributes(node.store, session, edit, current)
  try {
    await Promise.race([posted.promise, saving])
    await expect(saveDocumentAttributes(node.store, session, edit, current)).rejects.toThrow()
    expect(node.postCount()).toBe(1)
  } finally {
    release.resolve()
    await saving
  }
})

test('does not POST after the selected identity becomes stale during a save', async () => {
  const node = await fixture()
  const session = await node.load()
  let selected = owner.accountId
  node.onResourceAfterKeyLookup(() => {
    selected = writer.accountId
  })

  await expect(saveDocumentAttributes(node.store, session, edit, () => selected === owner.accountId)).rejects.toThrow()
  expect(selected).toBe(writer.accountId)
  expect(node.postCount()).toBe(0)
})

test('does not POST as a writer whose capability is revoked during a save', async () => {
  const node = await fixture(writer)
  const session = await node.load()
  expect(session.canWrite).toBe(true)
  let revoked = false
  node.onResourceAfterKeyLookup(() => {
    node.revoke()
    revoked = true
  })

  await expect(saveDocumentAttributes(node.store, session, edit, current)).rejects.toThrow()
  expect(revoked).toBe(true)
  expect(node.postCount()).toBe(0)
})
