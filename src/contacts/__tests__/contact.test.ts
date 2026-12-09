import {afterEach, expect, test} from 'bun:test'
import {decode, encode} from '@ipld/dag-cbor'
import {base58btc} from 'multiformats/bases/base58'
import {cidFromBytes, keyPairFromPrivateKey, sign, verifyBlob} from '../../crypto/index'
import {saveKey, type SecretStore} from '../../identity/index'
import {loadContactNames, publishContactName, searchPeople} from '../load'

const pair = keyPairFromPrivateKey(new Uint8Array(32).fill(8))
const owner = pair.accountId
const subject = keyPairFromPrivateKey(new Uint8Array(32).fill(7)).accountId
const tsid = base58btc.encode(new Uint8Array(10).fill(2))
const row = {id: `${owner}/${tsid}`, account: owner, subject, name: 'Old'}
const server = 'https://example.test'
const now = 1700000000111
const original = globalThis.fetch
afterEach(() => {
  globalThis.fetch = original
})
function mock(handler: (url: URL, init?: RequestInit) => unknown) {
  globalThis.fetch = (async (url, init) => {
    const value = handler(new URL(String(url)), init)
    return value instanceof Response ? value : Response.json({json: value})
  }) as typeof fetch
}
function keys(): SecretStore {
  const map = new Map<string, string>()
  const store = {
    get: (k: string) => map.get(k) ?? null,
    set: (k: string, v: string) => {
      map.set(k, v)
    },
    forget: (k: string) => {
      map.delete(k)
    },
  }
  saveKey(store, pair, 'Owner', now)
  return store
}
function boundary(rows: unknown, ack?: (cid: string) => unknown) {
  const posts: Uint8Array[] = []
  mock((url, init) => {
    if (url.pathname === '/api/AccountContacts') {
      expect(url.search).toBe(`?__value=${owner}`)
      return rows
    }
    expect(url.pathname).toBe('/api/PublishBlobs')
    expect(init?.method).toBe('POST')
    const body = decode<{blobs: {data: Uint8Array}[]}>(init!.body as Uint8Array)
    expect(body.blobs).toHaveLength(1)
    const data = body.blobs[0]!.data
    posts.push(data)
    expect(verifyBlob(data)).toBe(true)
    const cid = cidFromBytes(data).toString()
    return ack ? ack(cid) : {cids: [cid]}
  })
  return posts
}
const save = (name: string) => publishContactName(keys(), server, owner, subject, name, now)

test('create matches desktop canonical signed bytes; trim and bind to the requested signer', async () => {
  const posts = boundary([])
  expect(await save('  Café  ')).toEqual({account: owner, subject, ok: true, error: '', name: 'Café'})
  const blob = {
    type: 'Contact',
    signer: base58btc.decode(owner),
    sig: new Uint8Array(64),
    ts: BigInt(now),
    subject: base58btc.decode(subject),
    name: 'Café',
  }
  expect(posts[0]).toEqual(encode({...blob, sig: sign(pair.privateKey, encode(blob))}))
})
for (const [name, subscribe] of [
  ['Renamed', {profile: true}],
  ['  ', {site: true}],
  ['', {site: true, profile: true}],
  ['', undefined],
] as const) {
  test(`replace ${JSON.stringify({name, subscribe})} without dropping follow or changing record ID`, async () => {
    const posts = boundary([{...row, subscribe}])
    expect((await save(name)).ok).toBe(true)
    const data = decode<any>(posts[0]!)
    expect(data.id).toBe(tsid)
    expect(data.account).toEqual(base58btc.decode(owner))
    expect(data.subject).toEqual(subscribe || name.trim() ? base58btc.decode(subject) : undefined)
    expect(data.name).toBe(name.trim() || undefined)
    expect(data.subscribe).toEqual(subscribe)
  })
}
test('requires a successful matching-CID acknowledgment', async () => {
  for (const response of [{}, {cids: ['wrong']}, new Response(null, {status: 503})]) {
    const posts = boundary([], () => response)
    expect((await save('Name')).ok).toBe(false)
    expect(posts).toHaveLength(1)
  }
})
test('failed, ambiguous, truncated or wrong-account read cannot be treated as a new contact', async () => {
  for (const rows of [
    null,
    [row, row],
    [{...row, account: subject}],
    [{...row, subscribe: {profile: 'no'}}],
    Array.from({length: 100}, () => ({...row, subject: owner})),
    new Response(null, {status: 502}),
  ]) {
    const posts = boundary(rows)
    expect((await save('New')).ok).toBe(false)
    expect(posts).toHaveLength(0)
  }
})
test('no change or oversize UTF-8 name does not post', async () => {
  const posts = boundary([row])
  expect((await save('  Old')).ok).toBe(true)
  expect((await save('é'.repeat(129))).ok).toBe(false)
  expect(posts).toHaveLength(0)
})
test('one scoped list per read, signed out is empty, no per-person fetch', async () => {
  let calls = 0
  mock((url) => {
    calls++
    const account = url.searchParams.get('__value')
    return [{...row, account, name: account === owner ? 'My name' : ''}]
  })
  expect(await loadContactNames(server, '')).toEqual([])
  expect((await loadContactNames(server, owner))[0]?.name).toBe('My name')
  expect((await loadContactNames(server, subject))[0]?.name).toBe('')
  expect(calls).toBe(2)
})
test('search uses the perspective and returns each person once, with no third-party alias as public name', async () => {
  let calls = 0
  const hit = (type: string, uid: string, title: string, path: string[] = []) => ({
    type,
    id: {uid, path},
    title,
    icon: 'icon',
  })
  mock((url) => {
    calls++
    expect(url.pathname).toBe('/api/Search')
    expect(url.searchParams.get('query')).toBe('Joe')
    expect(url.searchParams.get('entityKindFilter')).toBe('[1,4]')
    expect(url.searchParams.get('perspectiveAccountUid')).toBe(owner)
    return {
      entities: [
        hit('document', owner, 'Joe'),
        hit('contact', subject, 'Joe Bloggs'),
        hit('profile', subject, 'Joseph'),
        hit('profile', owner, 'Not a person', ['notes']),
        hit('contact', owner, 'Joey'),
        hit('profile', 'invalid', 'Joe'),
      ],
    }
  })
  expect(await searchPeople(server, owner, ' ')).toEqual([])
  expect(await searchPeople(server, owner, ' Joe ')).toEqual([
    {uid: subject, name: 'Joseph', icon: 'icon'},
    {uid: owner, name: '', icon: 'icon'},
  ])
  expect(calls).toBe(1)
})
