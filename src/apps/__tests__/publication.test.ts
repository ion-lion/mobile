import {afterEach, expect, test} from 'bun:test'
import {cidFromBytes, keyPairFromPrivateKey, principalToString, verifyBlob} from '../../crypto/index'
import {decode} from '../../crypto/cbor'
import {saveKey, type SecretStore} from '../../identity/index'
import {sources} from '../sources'

// These public deterministic fixtures never touch a real keychain, gateway, app runtime or daemon.
const owner = keyPairFromPrivateKey(new Uint8Array(32).fill(1))
const writer = keyPairFromPrivateKey(new Uint8Array(32).fill(2))
const cap = cidFromBytes(new Uint8Array([3])).toString()
const gateway = 'https://publication.invalid'
const runtime = 'https://runtime.invalid/hm/api/apps'
const parent = '/projects'
const path = '/projects/meteo-report'
const parentAddress = 'hm://' + owner.accountId + parent
const address = 'hm://' + owner.accountId + path
const now = 1796847000000
const originalFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = originalFetch
})

function keyStore(pair = owner): SecretStore {
  const m = new Map<string, string>()
  const store = {
    get: (k: string) => m.get(k) ?? null,
    set: (k: string, v: string) => {
      m.set(k, v)
    },
    forget: (k: string) => {
      m.delete(k)
    },
  }
  saveKey(store, pair, 'test signer', now)
  return store
}
const base = (signer = owner.accountId): [string, string, string, string, string] => [
  gateway,
  gateway,
  signer,
  owner.accountId,
  'projects',
]
const create = (pair = owner, location = base(pair.accountId), name = ' Météo Report ', url = runtime + '/') =>
  sources.appCreate([...location, name, ' Forecasts ', url, now], keyStore(pair))
const writerGrant = {
  id: cap,
  issuer: owner.accountId,
  account: owner.accountId,
  path: parent,
  delegate: writer.accountId,
  role: 'WRITER',
  isExact: false,
}

type MockOptions = {
  grants?: unknown[]
  occupied?: string
  confirmed?: boolean
  status?: number
  parentType?: string
  parentVisibility?: string
}
function fixture(opts: MockOptions = {}, root = false) {
  const parentPath = root ? '' : parent
  const targetPath = parentPath + '/meteo-report'
  const parentId = 'hm://' + owner.accountId + parentPath
  const targetId = 'hm://' + owner.accountId + targetPath
  const calls: {method: string; key: string; target: string | null}[] = []
  let change: any,
    ref: any,
    version = '',
    metadata: any
  const answer = (value: unknown) => Response.json({json: value})
  globalThis.fetch = (async (input, init) => {
    const u = new URL(String(input))
    expect(u.origin).toBe(gateway)
    const key = u.pathname.replace('/api/', '')
    const target = u.searchParams.get('id') ?? u.searchParams.get('targetId')
    calls.push({method: init?.method ?? 'GET', key, target})
    if (key === 'ListCapabilities') return answer({capabilities: opts.grants ?? []})
    if (key === 'Resource' && target === parentId)
      return answer({
        type: opts.parentType ?? 'document',
        document: {
          account: owner.accountId,
          path: parentPath,
          version: cap,
          visibility: opts.parentVisibility ?? 'PUBLIC',
        },
      })
    if (key === 'Resource' && target === targetId)
      return answer(
        version
          ? {
              type: 'document',
              document: {
                account: owner.accountId,
                path: targetPath,
                version,
                genesis: opts.confirmed === false ? cap : version,
                metadata,
              },
            }
          : {type: opts.occupied ?? 'not-found'},
      )
    if (key !== 'PublishBlobs') throw new Error(`Unexpected HTTP request: ${key}`)
    expect(init?.method).toBe('POST')
    expect(init?.redirect).toBe('error')
    const envelope = decode<any>(init!.body as Uint8Array)
    expect(Object.keys(envelope)).toEqual(['blobs'])
    expect(envelope.blobs).toHaveLength(2)
    for (const b of envelope.blobs) {
      expect(Object.keys(b).every((k) => k === 'cid' || k === 'data')).toBe(true)
      expect(verifyBlob(b.data)).toBe(true)
    }
    const [content, pointer] = envelope.blobs
    version = cidFromBytes(content.data).toString()
    expect(content.cid).toBe(version)
    change = decode<any>(content.data)
    ref = decode<any>(pointer.data)
    expect(change.type).toBe('Change')
    expect(change.genesis).toBeUndefined()
    expect(ref.type).toBe('Ref')
    expect(ref.path).toBe(targetPath)
    expect(ref.genesisBlob.toString()).toBe(version)
    expect(ref.heads.map(String)).toEqual([version])
    expect(change.body.ops).toHaveLength(1)
    expect(change.body.ops[0].type).toBe('SetAttributes')
    metadata = Object.fromEntries(change.body.ops[0].attrs.map((a: any) => [a.key.join('.'), a.value]))
    expect(metadata).toEqual({
      name: 'Météo Report',
      summary: 'Forecasts',
      type: 'hm://hyper.media/app',
      appEnvironmentUrl: runtime,
    })
    return opts.status
      ? new Response('', {status: opts.status})
      : answer({cids: [version, cidFromBytes(pointer.data).toString()]})
  }) as typeof fetch
  return {calls, blobs: () => ({change, ref, version})}
}

test('owner: confirms the signed genesis and exact target after one POST, and never calls runtime', async () => {
  const f = fixture()
  expect(await sources.appCreateAccess(base(), keyStore())).toEqual({writable: true, error: ''})
  const result = await create()
  expect(result).toEqual({ok: true, error: '', address, version: f.blobs().version})
  const {change, ref} = f.blobs()
  expect(principalToString(change.signer)).toBe(owner.accountId)
  expect(principalToString(ref.signer)).toBe(owner.accountId)
  expect(ref.space).toBeUndefined()
  expect(ref.capability).toBeUndefined()
  expect(f.calls.filter((c) => c.method === 'POST')).toHaveLength(1)
  expect(f.calls.at(-1)).toEqual({key: 'Resource', method: 'GET', target: address})
})

test('recursive writer: queries parent for menu, rechecks child at submit, binds proof to signed Ref', async () => {
  const f = fixture({grants: [writerGrant]})
  expect((await sources.appCreateAccess(base(writer.accountId), keyStore(writer))).writable).toBe(true)
  expect((await create(writer)).ok).toBe(true)
  expect(f.calls.filter((c) => c.key === 'ListCapabilities').map((c) => c.target)).toEqual([parentAddress, address])
  const {change, ref} = f.blobs()
  expect(principalToString(ref.space)).toBe(owner.accountId)
  expect(principalToString(change.signer)).toBe(writer.accountId)
  expect(principalToString(ref.signer)).toBe(writer.accountId)
  expect(ref.capability.toString()).toBe(cap)
})

test('exact child grant can publish that path but is not a recursive parent grant', async () => {
  fixture({grants: [{...writerGrant, path, isExact: true}]})
  expect((await sources.appCreateAccess(base(writer.accountId), keyStore(writer))).writable).toBe(false)
  expect((await create(writer)).ok).toBe(true)
})

for (const grant of [
  {isExact: true},
  {noRecursive: true},
  {path: '/project'},
  {delegate: owner.accountId},
  {account: writer.accountId},
  {role: 'READER'},
  {id: 'bad'},
  {path: undefined},
]) {
  test(`inapplicable capability cannot publish: ${Object.keys(grant)[0]}`, async () => {
    const f = fixture({grants: [{...writerGrant, ...grant}]})
    expect(await create(writer)).toMatchObject({ok: false, error: 'Your account cannot write here'})
    expect(f.calls.some((c) => c.method === 'POST')).toBe(false)
  })
}

test('missing local identity, root escape, foreign read gateway and credential-bearing runtime cannot publish', async () => {
  const f = fixture()
  expect((await sources.appCreateAccess(base(writer.accountId), keyStore())).writable).toBe(false)
  for (const location of [
    [gateway, runtime, ...base().slice(2)],
    [...base().slice(0, 4), 'projects/../other'],
  ]) {
    expect((await create(owner, location as ReturnType<typeof base>)).ok).toBe(false)
  }
  expect((await create(owner, base(), 'test', 'https://u:p@runtime.invalid')).ok).toBe(false)
  expect((await create(owner, base(), '  ')).ok).toBe(false)
  expect(f.calls).toHaveLength(0)
})

for (const occupied of ['document', 'redirect', 'tombstone', 'error']) {
  test(`a ${occupied} lookup is not an available name`, async () => {
    const f = fixture({occupied})
    const result = await create()
    expect(result.ok).toBe(false)
    expect(result.error).toBe(
      occupied === 'error' ? 'The server could not check whether this name is available.' : 'Choose a different name',
    )
    expect(f.calls.some((c) => c.method === 'POST')).toBe(false)
  })
}

test('missing or private parent cannot create a public app', async () => {
  for (const opts of [{parentVisibility: 'PRIVATE'}, {parentType: 'not-found'}]) {
    const f = fixture(opts)
    expect((await create()).ok).toBe(false)
    expect(f.calls.some((c) => c.method === 'POST')).toBe(false)
  }
})

test('duplicate submission is rejected before a second POST', async () => {
  const f = fixture()
  const [a, b] = await Promise.all([create(), create()])
  expect([a.ok, b.ok]).toEqual([true, false])
  expect(f.calls.filter((c) => c.method === 'POST')).toHaveLength(1)
})

test('post refusal and unconfirmed 200 leave no successful address and never retry', async () => {
  for (const [opts, error] of [
    [{status: 403}, 'Your account cannot write here'],
    [{status: 409}, 'Choose a different name'],
    [{confirmed: false}, 'Publication is unconfirmed. Check the directory before trying again.'],
  ] as const) {
    const f = fixture(opts)
    expect(await create()).toMatchObject({ok: false, address: '', error})
    expect(f.calls.filter((c) => c.method === 'POST')).toHaveLength(1)
  }
})

test('a root-scoped writer can publish a top-level app', async () => {
  fixture({grants: [{...writerGrant, path: ''}]}, true)
  const location = base(writer.accountId)
  location[4] = ''
  expect((await sources.appCreateAccess(location, keyStore(writer))).writable).toBe(true)
  expect(await create(writer, location)).toMatchObject({ok: true, address: `hm://${owner.accountId}/meteo-report`})
})
