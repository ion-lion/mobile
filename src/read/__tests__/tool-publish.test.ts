import {afterEach, expect, test} from 'bun:test'
import {CID} from 'multiformats/cid'
import * as digest from 'multiformats/hashes/digest'
import {cidFromBytes, verifyBlob} from '../../crypto/blob'
import {decode} from '../../crypto/cbor'
import {keyPairFromPrivateKey, sha256, principalFromEd25519} from '../../crypto/primitives'
import {saveKey, type SecretStore} from '../../identity/index'
import {checkToolCreation, publishTool} from '../tool-publish'

const SERVER = 'https://fixture.invalid'
const OWNER = keyPairFromPrivateKey(new Uint8Array(32).fill(1))
const WRITER = keyPairFromPrivateKey(new Uint8Array(32).fill(2))
const T = 1712345999000
const HOST_HEAD = cidFromBytes(Uint8Array.of(1)).toString()
const GRANT = cidFromBytes(Uint8Array.of(2)).toString()
const TYPE = 'hm://hyper.media/tool'
const FETCH = globalThis.fetch
afterEach(() => {
  globalThis.fetch = FETCH
})

function keychain() {
  const keys = new Map<string, string>()
  const store: SecretStore = {
    get: (k) => keys.get(k) ?? null,
    set: (k, v) => {
      keys.set(k, v)
    },
    forget: (k) => {
      keys.delete(k)
    },
  }
  saveKey(store, OWNER, 'owner', T)
  saveKey(store, WRITER, 'writer', T)
  return store
}

// Only HTTP is simulated. Apply the signed payload to a tiny resource/list projection so the
// confirmation GETs are independent of the publish response. Capture every actual byte sent.
function fixture(kind: 'app' | 'agent' | 'space' = 'app') {
  const store = keychain()
  const uid = OWNER.accountId
  const path = kind === 'space' ? '' : `/tools/${kind}`
  const parent = `hm://${uid}${path}`
  const child = `${parent}/cafe_now-2`
  const caps: any[] = [{account: uid, delegate: WRITER.accountId, role: 'WRITER', path, id: GRANT}]
  const resources = new Map<string, any>([
    [
      parent,
      {
        type: 'document',
        document: {
          account: uid,
          path,
          visibility: 'PUBLIC',
          genesis: HOST_HEAD,
          version: HOST_HEAD,
          generationInfo: {generation: '42'},
          content: [{block: {id: 'notes', type: 'Paragraph', text: 'Keep this'}}],
          metadata: kind === 'space' ? {} : {type: `hm://hyper.media/${kind}`},
        },
      },
    ],
  ])
  const history = {
    latestVersion: HOST_HEAD,
    changes: [{id: HOST_HEAD, deps: [], createTime: new Date(T + 10).toISOString()}],
  }
  let blobs: {cid?: string; data: Uint8Array}[] = []
  const calls: string[] = []
  let afterWrite = () => Response.json({ok: true})
  const missing = (id: string) => ({
    type: 'not-found',
    id: {uid, path: id.slice(`hm://${uid}`.length).split('/').filter(Boolean)},
  })
  globalThis.fetch = (async (input: any, init: any) => {
    const u = new URL(String(input))
    expect(u.origin).toBe(SERVER)
    const key = u.pathname.slice('/api/'.length)
    const target = u.searchParams.get('id') ?? u.searchParams.get('targetId') ?? ''
    calls.push(key + ' ' + target)
    const respond = (x: unknown) => (x instanceof Response ? x : Response.json({json: x}))
    if (key === 'Resource') return respond(resources.get(target) ?? missing(target))
    if (key === 'ListChanges' && target === parent) return respond(history)
    if (key === 'ListCapabilities') return respond({capabilities: caps})
    if (key !== 'PublishBlobs' || init.method !== 'POST') throw new Error(`Unexpected ${u}`)
    expect(init.headers['Content-Type']).toBe('application/cbor')
    blobs = decode<{blobs: typeof blobs}>(init.body).blobs
    const changes = new Map<string, any>()
    for (const {cid, data} of blobs) {
      if (cid && CID.parse(cid).code !== 0x71) continue
      const o = decode<any>(data)
      if (o.type === 'Change') {
        changes.set(cid!, o)
        continue
      }
      if (o.type !== 'Ref') throw new Error('Unexpected signed blob')
      const id = `hm://${uid}${o.path}`
      const version = String(o.heads[0])
      const delta = changes.get(version)
      const doc = resources.get(id)?.document ?? {account: uid, path: o.path, content: [], metadata: {}}
      doc.genesis = String(o.genesisBlob)
      doc.version = version
      for (const op of delta.body.ops) {
        if (op.type === 'SetAttributes') for (const {key, value} of op.attrs) doc.metadata[key[0]] = value
        if (op.type === 'ReplaceBlock') doc.content.unshift({block: {...op.block, attributes: {view: op.block.view}}})
      }
      resources.set(id, {type: 'document', document: doc})
    }
    return afterWrite()
  }) as typeof fetch
  return {
    uid,
    path,
    parent,
    child,
    store,
    caps,
    calls,
    history,
    resources,
    post: (f: typeof afterWrite) => {
      afterWrite = f
    },
    blobs: () => blobs,
    run: (signer = OWNER.accountId, name = '  _Café_now — 2!  ', summary = '  Describe it  ') =>
      publishTool(SERVER, parent, signer, kind, name, summary, T + 0.25, store),
    check: (signer = OWNER.accountId) => checkToolCreation(SERVER, parent, signer, kind, store),
  }
}

for (const kind of ['app', 'agent', 'space'] as const) {
  test(`${kind}: selected key signs document and ${
    kind === 'space' ? 'no host' : 'one host Card'
  } in a single batch`, async () => {
    const f = fixture(kind)
    const signer = kind === 'app' ? WRITER : OWNER
    await f.check(signer.accountId)
    expect(await f.run(signer.accountId)).toBe(f.child)
    expect(f.calls.filter((x) => x.startsWith('PublishBlobs'))).toHaveLength(1)
    const blobs = f.blobs()
    expect(blobs).toHaveLength(kind === 'space' ? 4 : 6)
    // Both content CIDs hash the actual supplied bytes with the correct UnixFS codecs.
    for (const [i, codec] of [0x55, 0x70].entries()) {
      const b = blobs[i]!
      expect(b.cid).toBe(CID.createV1(codec, digest.create(0x12, sha256(b.data))).toString())
    }
    expect(new TextDecoder().decode(blobs[0]!.data)).toBe('export default async function (input) {\n  return {}\n}\n')
    expect(blobs[1]!.cid).toBe('bafybeicn7oky3oaxeega6pl4n6w6rmvwhdtik4pjw2fxbmvxczvidzz2uq')
    for (const b of blobs.slice(2)) {
      expect(verifyBlob(b.data)).toBe(true)
      expect(decode<any>(b.data).signer).toEqual(principalFromEd25519(signer.publicKey))
      if (b.cid) expect(b.cid).toBe(cidFromBytes(b.data).toString())
    }
    const change = decode<any>(blobs[2]!.data),
      ref = decode<any>(blobs[3]!.data)
    expect(change.genesis).toBeUndefined()
    expect(change.deps).toBeUndefined()
    expect(String(ref.genesisBlob)).toBe(blobs[2]!.cid!)
    expect(ref.heads.map(String)).toEqual([blobs[2]!.cid])
    expect(ref.path).toBe(`${f.path}/cafe_now-2`)
    expect(ref.generation).toBe(T)
    expect(change.ts).toBe(T)
    expect(f.resources.get(f.child).document.metadata).toEqual({
      type: TYPE,
      name: '_Café_now — 2!',
      summary: 'Describe it',
      code: `ipfs://${blobs[1]!.cid}`,
    })
    if (kind === 'space') {
      expect(f.calls.some((s) => s.startsWith('ListChanges'))).toBe(false)
      expect(f.resources.get(f.parent).document.content).toHaveLength(1)
    } else {
      const host = decode<any>(blobs[4]!.data),
        hostRef = decode<any>(blobs[5]!.data)
      expect(host.deps.map(String)).toEqual([HOST_HEAD])
      expect(String(host.genesis)).toBe(HOST_HEAD)
      expect(host.ts).toBe(T + 11)
      expect(host.depth).toBe(1)
      expect(hostRef.generation).toBe(42)
      expect(hostRef.path).toBe(f.path)
      const [replace, move] = host.body.ops
      expect(host.body.ops).toHaveLength(2)
      expect(replace.block).toMatchObject({type: 'Embed', link: f.child, view: 'Card'})
      expect(move).toEqual({type: 'MoveBlocks', parent: '', blocks: [replace.block.id]})
      if (signer === WRITER)
        for (const r of [ref, hostRef]) {
          expect(r.space).toEqual(principalFromEd25519(OWNER.publicKey))
          expect(String(r.capability)).toBe(GRANT)
        }
      else expect(hostRef.capability).toBeUndefined()
    }
  })
}

test('only an explicit miss allows a write; normalized collisions never modify or number an occupied path', async () => {
  for (const type of ['document', 'redirect', 'tombstone', 'comment', 'error', 'bad-result']) {
    const f = fixture()
    f.resources.set(f.child, {type})
    await expect(f.run()).rejects.toThrow(['error', 'bad-result'].includes(type) ? 'verify' : 'name is taken')
    expect(f.blobs()).toHaveLength(0)
  }
  const f = fixture()
  f.resources.set(f.child, new Response('offline', {status: 503}))
  await expect(f.run()).rejects.toThrow('503')
  expect(f.blobs()).toHaveLength(0)
})

test('gate and submission reject missing keys, stale kind, aliases, redirects, wrong address and historical views', async () => {
  const f = fixture()
  await expect(f.check('missing')).rejects.toThrow('not on this device')
  await expect(f.run('missing')).rejects.toThrow('not on this device')
  for (const id of [
    `${f.parent}#block`,
    `${f.parent}?v=${HOST_HEAD}`,
    `${f.parent}/:directory`,
    f.parent + '/',
    f.parent.replace('hm://', 'https://test.invalid/hm/'),
  ]) {
    await expect(checkToolCreation(SERVER, id, f.uid, 'app', f.store)).rejects.toThrow('canonical')
  }
  expect(f.calls).toHaveLength(0)
  await f.check()
  f.resources.get(f.parent).document.metadata.type = TYPE
  await expect(f.run()).rejects.toThrow('no longer')
  f.resources.get(f.parent).document.path = '/moved'
  await expect(f.run()).rejects.toThrow('moved')
  f.resources.set(f.parent, {type: 'redirect'})
  await expect(f.run()).rejects.toThrow('moved')
  expect(f.blobs()).toHaveLength(0)
})

test('capability grants must still cover this signer, space and child with a path-boundary match', async () => {
  for (const invalid of [
    {account: 'wrong'},
    {delegate: 'wrong'},
    {role: 'READER'},
    {isExact: true},
    {noRecursive: true},
    {path: '/tool'},
  ]) {
    const f = fixture()
    await f.check(WRITER.accountId)
    Object.assign(f.caps[0], invalid)
    await expect(f.check(WRITER.accountId)).rejects.toThrow('writer access')
    await expect(f.run(WRITER.accountId)).rejects.toThrow('writer access')
    expect(f.blobs()).toHaveLength(0)
  }
  const f = fixture()
  await f.check(WRITER.accountId)
  f.caps.length = 0
  await expect(f.run(WRITER.accountId)).rejects.toThrow('writer access')
  expect(f.blobs()).toHaveLength(0)
})

test('unusable host history and a pre-existing dangling tool Card never result in a child-only publish', async () => {
  const f = fixture()
  f.history.latestVersion = 'other'
  await expect(f.run()).rejects.toThrow('host history')
  f.resources.get(f.parent).document.content.push({block: {type: 'Embed', link: f.child}})
  await expect(f.run()).rejects.toThrow('name is taken')
  expect(f.blobs()).toHaveLength(0)
})

test('lost publish response is success only when both the exact signed tool and one Card are visible', async () => {
  const f = fixture('agent')
  f.post(() => {
    throw new Error('connection lost')
  })
  expect(await f.run()).toBe(f.child)
  expect(f.calls.filter((s) => s.startsWith('PublishBlobs'))).toHaveLength(1)
  expect(f.calls.slice(-2).sort()).toEqual([`Resource ${f.parent}`, `Resource ${f.child}`].sort())
})

for (const outcome of ['other genesis', 'missing tool', 'missing Card', 'duplicate Card', 'not Card', 'unreachable']) {
  test(`uncertain publish: ${outcome} does not navigate or send again`, async () => {
    const f = fixture()
    f.post(() => {
      const d = f.resources.get(f.child).document,
        h = f.resources.get(f.parent).document
      if (outcome === 'other genesis') d.genesis = HOST_HEAD
      if (outcome === 'missing tool') f.resources.delete(f.child)
      if (outcome === 'missing Card') h.content = []
      if (outcome === 'duplicate Card') h.content.push(h.content[0])
      if (outcome === 'not Card') h.content[0].block.attributes.view = 'Content'
      if (outcome === 'unreachable') f.resources.set(f.parent, new Response(null, {status: 503}))
      return new Response(null, {status: 503})
    })
    await expect(f.run()).rejects.toThrow(/confirm the tool and its host Card \(HTTP 503\)/)
    expect(f.calls.filter((s) => s.startsWith('PublishBlobs'))).toHaveLength(1)
  })
}

test('simultaneous calls for the same normalized name cannot send duplicate batches', async () => {
  const f = fixture('space'),
    p = f.run()
  await expect(f.run(f.uid, 'cafe_now-2')).rejects.toThrow('Already creating')
  expect(await p).toBe(f.child)
  await expect(f.run(f.uid, 'Café_Now-2')).rejects.toThrow('name is taken')
  expect(f.calls.filter((s) => s.startsWith('PublishBlobs'))).toHaveLength(1)
})

test('a miss for a different lookup or a private parent cannot authorize publication', async () => {
  const f = fixture()
  f.resources.set(f.child, {type: 'not-found', id: {uid: f.uid, path: ['wrong']}})
  await expect(f.run()).rejects.toThrow('verify that the tool name is free')
  f.resources.get(f.parent).document.visibility = 'PRIVATE'
  await expect(f.run()).rejects.toThrow('public destination')
  expect(f.blobs()).toHaveLength(0)
})
