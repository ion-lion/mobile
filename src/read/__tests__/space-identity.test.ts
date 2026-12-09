import {afterEach, expect, test} from 'bun:test'
import {decode} from '../../crypto/cbor'
import {keyPairFromPrivateKey, principalFromEd25519, verifyBlob} from '../../crypto/index'
import {removeKey, saveKey, SECRET, type SecretStore} from '../../identity/index'
import {loadSpaceIdentity, saveSpaceIdentity, type SpaceIdentity} from '../space-identity'

const original = globalThis.fetch
afterEach(() => {
  globalThis.fetch = original
})
const pair = keyPairFromPrivateKey(new Uint8Array(32).fill(1))
const other = keyPairFromPrivateKey(new Uint8Array(32).fill(2))
const uid = pair.accountId
const genesis = 'bafyreid7yfnulrdqkkj4as6zrtciaxaj44rhhyiihqvhfksj6wtfociwfi'
const headA = 'bafyreic6dhroy2q4lmb5icvr42uyjgspmyt6ev4tgnv4arguearfwxlx2i'
const headB = 'bafyreieb2762xt4zwflrhgxi2o2xysxgmzugfvv2iswy5ckglj3y4rxhh4'
const version = headA + '.' + headB
const now = 1700000000123
const old = {name: 'Original', logo: '', favicon: `ipfs://${headA}`, cover: ''}
const renamed = {...old, name: 'New'}
const ok = {ok: true, error: ''}
type Batch = {blobs: {cid?: string; data: Uint8Array}[]}

let sequence = 0
function fixture() {
  const server = `https://space-${++sequence}.test`
  const values = new Map<string, string>()
  const store: SecretStore = {
    get: (k) => values.get(k) ?? null,
    set: (k, v) => {
      values.set(k, v)
    },
    forget: (k) => {
      values.delete(k)
    },
  }
  saveKey(store, pair, 'Owner', now)
  const doc = {
    account: uid,
    path: '',
    genesis,
    version,
    generationInfo: {generation: '42'},
    metadata: {name: old.name, icon: old.favicon, summary: 'keep', theme: {headerLayout: 'Center'}} as Record<
      string,
      unknown
    >,
    content: [{block: {id: 'keep'}}],
  }
  const history = {
    latestVersion: version,
    changes: [
      {id: headA, deps: [genesis]},
      {id: headB, deps: [genesis]},
      {id: genesis, deps: []},
    ],
  }
  const apply = (batch: Batch) => {
    const change = decode<any>(batch.blobs[0]!.data)
    for (const op of change.body.ops) for (const a of op.attrs) doc.metadata[a.key[0]] = a.value
    doc.version = batch.blobs[0]!.cid!
  }
  const api = {
    resource: (): unknown => ({type: 'document', document: doc}),
    history: (): unknown => history,
    publish: (batch: Batch): unknown => {
      apply(batch)
      return {}
    },
  }
  const calls: string[] = []
  const batches: Batch[] = []
  globalThis.fetch = (async (url, init) => {
    const u = new URL(String(url))
    expect(u.origin).toBe(server)
    calls.push(u.pathname)
    let result: unknown
    switch (u.pathname) {
      case '/api/Resource':
        expect(u.searchParams.get('id')).toBe(`hm://${uid}`)
        result = api.resource()
        break
      case '/api/ListChanges':
        expect(u.searchParams.get('targetId')).toBe(`hm://${uid}`)
        result = api.history()
        break
      case '/api/PublishBlobs': {
        expect(init?.method).toBe('POST')
        expect(new Headers(init?.headers).get('content-type')).toBe('application/cbor')
        const batch = decode<Batch>(init!.body as Uint8Array)
        batches.push(batch)
        result = api.publish(batch)
        break
      }
      default:
        throw new Error('Unexpected endpoint')
    }
    return result instanceof Response ? result : Response.json({json: result})
  }) as typeof fetch
  return {
    store,
    doc,
    server,
    calls,
    batches,
    api,
    apply,
    history,
    save: (draft: SpaceIdentity = renamed, timestamp = now) =>
      saveSpaceIdentity(store, server, uid, uid, old, draft, timestamp),
  }
}

test('load maps desktop metadata and absent images without rendering fallbacks', async () => {
  const {doc, server} = fixture()
  expect(await loadSpaceIdentity(server, uid)).toEqual({...old, error: ''})
  Object.assign(doc.metadata, {seedExperimentalLogo: `ipfs://${genesis}`, cover: `ipfs://${headB}`})
  expect(await loadSpaceIdentity(server, uid)).toEqual({
    ...old,
    logo: `ipfs://${genesis}`,
    cover: `ipfs://${headB}`,
    error: '',
  })
})

test('refuses missing, redirected, child, wrong owner, unreadable, or offline roots rather than bootstrapping', async () => {
  const {api, doc, server, save, calls} = fixture()
  for (const resource of [
    {type: 'not-found'},
    {type: 'redirect'},
    {type: 'tombstone'},
    {type: 'document', document: {...doc, path: '/child'}},
    {type: 'document', document: {...doc, account: other.accountId}},
    {type: 'document', document: {...doc, metadata: {icon: 4}}},
    new Response('', {status: 503}),
  ]) {
    api.resource = () => resource
    expect((await loadSpaceIdentity(server, uid)).error).not.toBe('')
    expect((await save()).ok).toBe(false)
  }
  expect(new Set(calls)).toEqual(new Set(['/api/Resource']))
  calls.length = 0
  for (const target of [uid + '?v=' + headA, uid + '/child']) {
    expect((await loadSpaceIdentity(server, target)).error).not.toBe('')
  }
  expect(calls).toEqual([])
})

test('refuses another signer and a missing or mislabeled private key', async () => {
  const {server, store, save, calls} = fixture()
  saveKey(store, other, 'Other', now)
  expect((await saveSpaceIdentity(store, server, uid, other.accountId, old, renamed, now)).error).toContain('owner')
  removeKey(store, uid)
  expect((await save()).ok).toBe(false)
  const records = JSON.parse(store.get(SECRET)!)
  records[uid] = records[other.accountId]
  store.set(SECRET, JSON.stringify(records))
  expect((await save()).ok).toBe(false)
  expect(calls).toEqual([])
})

test('rechecks the signing key after the asynchronous history read', async () => {
  const {store, api, save, history, batches} = fixture()
  api.history = () => {
    removeKey(store, uid)
    return history
  }
  expect((await save()).error).toContain('key')
  expect(batches).toEqual([])
})

test('rejects meaningless name edits, empty names and invalid replacement refs', async () => {
  const {save, calls} = fixture()
  expect((await save({...old, name: ` ${old.name} `})).error).toContain('No changes')
  expect((await save({...old, name: '  '})).error).toContain('name')
  for (const logo of ['file:///tmp/local.png', 'ipfs://not-a-cid']) expect((await save({...old, logo})).ok).toBe(false)
  expect(calls).toEqual([])
})

test('one owner-signed Change and Ref patch only the requested fields on both latest heads', async () => {
  const {doc, save, batches} = fixture()
  const cover = `ipfs://${headB}`
  doc.metadata.cover = cover // other editor; no operation for this field
  const draft = {...old, name: ' New ', favicon: '', logo: `ipfs://${genesis}`}
  expect(await save(draft)).toEqual(ok)
  expect(batches).toHaveLength(1)
  const {blobs} = batches[0]!
  expect(blobs).toHaveLength(2)
  expect(blobs.every((b) => verifyBlob(b.data))).toBe(true)
  const change = decode<any>(blobs[0]!.data)
  const ref = decode<any>(blobs[1]!.data)
  expect(change.signer).toEqual(principalFromEd25519(pair.publicKey))
  expect(ref.signer).toEqual(change.signer)
  expect(ref.capability).toBeUndefined()
  expect(ref.path).toBeUndefined()
  expect(ref.generation).toBe(42)
  expect(ref.heads.map(String)).toEqual([blobs[0]!.cid])
  expect(change.genesis.toString()).toBe(genesis)
  expect(change.deps.map(String)).toEqual([headA, headB])
  expect(change.depth).toBe(2)
  expect(change.body.ops).toEqual([
    {type: 'SetAttributes', attrs: [{key: ['name'], value: 'New'}]},
    {type: 'SetAttributes', attrs: [{key: ['seedExperimentalLogo'], value: draft.logo}]},
    {type: 'SetAttributes', attrs: [{key: ['icon'], value: ''}]},
  ])
  expect(doc.metadata).toMatchObject({cover, summary: 'keep', theme: {headerLayout: 'Center'}})
})

test('already-applied fields are not conflicts or part of a remaining patch', async () => {
  const {doc, save, batches, calls} = fixture()
  doc.metadata.name = renamed.name
  expect(await save()).toEqual(ok)
  expect(calls).toEqual(['/api/Resource'])
  expect(await save({...renamed, cover: `ipfs://${headB}`})).toEqual(ok)
  expect(decode<any>(batches[0]!.blobs[0]!.data).body.ops).toEqual([
    {type: 'SetAttributes', attrs: [{key: ['cover'], value: `ipfs://${headB}`}]},
  ])
})

test('one edited-field conflict prevents the whole patch; inconsistent history also fails closed', async () => {
  const {doc, api, history, save, batches} = fixture()
  doc.metadata.icon = `ipfs://${headB}`
  expect((await save({...renamed, favicon: ''})).error).toContain('favicon changed')
  api.history = () => ({...history, latestVersion: headB})
  expect((await save()).ok).toBe(false)
  expect(batches).toEqual([])
})

test('concurrent duplicate submit produces one request', async () => {
  const {save, batches} = fixture()
  const first = save()
  expect((await save()).error).toContain('already')
  expect(await first).toEqual(ok)
  expect(batches).toHaveLength(1)
})

test('a lost publish response is confirmed by the live signed revision', async () => {
  const {save, api, apply, calls} = fixture()
  api.publish = (b) => {
    apply(b)
    throw new Error('disconnected')
  }
  expect(await save()).toEqual(ok)
  expect(calls.at(-1)).toBe('/api/Resource')
})

test('retry reconciles a late visible save without posting again, even after unrelated edits', async () => {
  const {save, doc, batches, api, apply, history} = fixture()
  api.publish = () => new Response('', {status: 502})
  expect((await save()).error).toContain('not confirmed')
  apply(batches[0]!)
  const cid = doc.version
  doc.version = 'bafyreigdgkz5fpmbla6sp3d53is663uyyjcbskwbdkni7m7ljatdw67kbu'
  doc.metadata.cover = `ipfs://${headA}`
  api.history = () => ({
    latestVersion: doc.version,
    changes: [...history.changes, {id: cid, deps: [headA, headB]}, {id: doc.version, deps: [cid]}],
  })
  expect(await save(renamed, now + 1000)).toEqual(ok)
  expect(batches).toHaveLength(1)
})

test('identical metadata from a different change does not confirm a known signed attempt', async () => {
  const {save, doc, batches, api} = fixture()
  api.publish = () => {
    doc.metadata.name = renamed.name
    return {}
  }
  expect((await save()).ok).toBe(false)
  expect((await save()).ok).toBe(false)
  expect(batches).toHaveLength(1)
})

test('an unconfirmed retry on unchanged heads sends the same bytes, not a second revision', async () => {
  const {save, api, apply, batches} = fixture()
  api.publish = () => ({})
  expect((await save()).error).toContain('not confirmed')
  api.publish = (b) => {
    apply(b)
    return {}
  }
  expect(await save(renamed, now + 5000)).toEqual(ok)
  expect(batches).toHaveLength(2)
  expect(batches[0]).toEqual(batches[1])
})

test('retry does not undo an edit reverting an earlier unconfirmed publish to baseline', async () => {
  const {save, doc, batches, api, history} = fixture()
  api.publish = () => ({})
  expect((await save()).ok).toBe(false)
  const cid = batches[0]!.blobs[0]!.cid!
  doc.version = 'bafyreigdgkz5fpmbla6sp3d53is663uyyjcbskwbdkni7m7ljatdw67kbu'
  api.history = () => ({
    latestVersion: doc.version,
    changes: [...history.changes, {id: cid, deps: [headA, headB]}, {id: doc.version, deps: [cid]}],
  })
  expect((await save()).error).toContain('changed after your save')
  expect(batches).toHaveLength(1)
})
