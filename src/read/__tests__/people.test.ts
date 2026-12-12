import {afterEach, expect, test} from 'bun:test'
import {base58btc} from 'multiformats/bases/base58'
import {verifyBlob, cidFromBytes} from '../../crypto/blob'
import {decode} from '../../crypto/cbor'
import {keyPairFromPrivateKey} from '../../crypto/primitives'
import {saveKey, type SecretStore} from '../../identity/index'
import {shortId} from '../ids'
import {grantWriter, inviteAccountId, loadPeople, searchPeople} from '../people'

const server = 'https://people.invalid'
const ts = 1770000000000
const pairs = Array.from({length: 8}, (_, i) => keyPairFromPrivateKey(new Uint8Array(32).fill(i + 1)))
const [owner, writer, device, member, alias, other, guest, oldAlias] = pairs.map((p) => p.accountId) as [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
]
const ref = `${owner}/research/lab`
const page = ['research', 'lab']
function store() {
  const data = new Map<string, string>()
  const s: SecretStore = {
    get: (k) => data.get(k) ?? null,
    set: (k, v) => {
      data.set(k, v)
    },
    forget: (k) => {
      data.delete(k)
    },
  }
  saveKey(s, pairs[0]!, 'Owner', ts)
  saveKey(s, pairs[2]!, 'Device', ts)
  return s
}
const original = globalThis.fetch
afterEach(() => {
  globalThis.fetch = original
})
function mockApi(handler: (method: string, params: URLSearchParams, init: RequestInit) => unknown) {
  globalThis.fetch = (async (input, init) => {
    const url = new URL(String(input))
    expect(url.origin).toBe(server)
    const result = await handler(url.pathname.replace('/api/', ''), url.searchParams, init ?? {})
    return result instanceof Response ? result : Response.json({json: result})
  }) as typeof fetch
}
const profile = (uid: string, name?: string) => ({id: {uid}, metadata: name ? {name, icon: 'ipfs://test-icon'} : null})
const cap = (accountUid: string, path: string[], role = 'writer') => ({accountUid, role, grantId: {uid: owner, path}})
const memberRow = (uid: string) => ({role: 'member', account: {uid}})
const raw = (delegate: string, role = 'AGENT', path = '') => ({account: owner, delegate, role, path})
function list() {
  return {
    publisherUid: owner,
    accounts: {[owner]: profile(owner, 'Publisher')},
    parentCapabilities: [],
    grantedCapabilities: [],
    grantedMembers: [],
    members: [],
  }
}

test('groups effective people once by canonical account; writers outrank devices and members', async () => {
  const lookups: string[] = []
  mockApi((method, params) => {
    if (method === 'Account') {
      lookups.push(params.get('id')!)
      return {type: 'account', ...profile(device, 'Phone')}
    }
    const targetId = params.get('targetId')
    if (targetId === `hm://${owner}`) {
      expect(method).toBe('ListDocumentCollaborators')
      return {
        ...list(),
        accounts: {...list().accounts, [member]: profile(member, 'Space member')},
        grantedCapabilities: [{...cap(guest, []), isExact: true}],
        grantedMembers: [{account: {uid: guest}, role: 'writer'}],
        members: [memberRow(writer), memberRow(device), memberRow(member), memberRow(owner)],
      }
    }
    expect(targetId).toBe(`hm://${ref}`)
    if (method === 'ListCapabilities')
      return {
        capabilities: [
          raw(oldAlias),
          raw(writer),
          raw(owner),
          raw(oldAlias),
          raw(other, 'AGENT', '/research/l'),
          {...raw(guest), isExact: true},
        ],
      }
    expect(method).toBe('ListDocumentCollaborators')
    return {
      ...list(),
      accounts: {
        [owner]: profile(owner, 'Publisher'),
        [alias]: profile(writer, 'Ana'),
        [writer]: profile(writer, 'Ana'),
      },
      parentCapabilities: [
        cap(alias, ['research']),
        cap(other, ['research', 'l']),
        cap(guest, ['research', 'lab', 'child']),
      ],
      grantedCapabilities: [cap(writer, page), cap(owner, page)],
      grantedMembers: [{account: {uid: writer}, role: 'writer'}],
    }
  })
  const result = await loadPeople(server, ref)
  expect(result.count).toBe(4)
  expect(result.ownerUid).toBe(owner)
  expect(result.scope).toBe('/research/lab')
  expect(result.rows.map((x) => [x.uid, x.role, x.name])).toEqual([
    [owner, 'Publisher', 'Publisher'],
    [writer, 'Writer', 'Ana'],
    [device, 'Device', 'Phone'],
    [member, 'Member', 'Space member'],
  ])
  expect(result.rows[1]!.icon).toBe(server + '/hm/api/image/test-icon?size=S')
  expect(lookups).toEqual([oldAlias])
})
test('owner alone differs from incomplete or unavailable data', async () => {
  mockApi((method) => (method === 'ListCapabilities' ? {capabilities: []} : list()))
  expect(await loadPeople(server, owner)).toMatchObject({count: 1, scope: 'Entire space'})
  for (const damaged of [{...list(), accounts: {}}, {...list(), members: undefined}, new Response('', {status: 503})]) {
    mockApi((method) => (method === 'ListCapabilities' ? {capabilities: []} : damaged))
    await expect(loadPeople(server, owner)).rejects.toThrow()
  }
})
test('a failed root membership lookup is not reported as an empty child People list', async () => {
  mockApi((method, q) => {
    if (method === 'ListCapabilities') return {capabilities: []}
    if (q.get('targetId') === `hm://${owner}`) return new Response('', {status: 503})
    return list()
  })
  await expect(loadPeople(server, ref)).rejects.toThrow()
})

test('accepts supported account principals and explicit hm root/profile only', async () => {
  const p256 = base58btc.encode(new Uint8Array([0x80, 0x24, 0x02, ...new Uint8Array(32).fill(3)]))
  for (const id of [member, p256])
    for (const input of [id, `hm://${id}`, `hm://${id}/`, `hm://${id}/:profile`])
      expect(inviteAccountId(input)).toBe(id)
  const requested: string[] = []
  mockApi((method) => {
    requested.push(method)
    return {type: 'account-not-found', uid: member}
  })
  for (const input of [
    `hm://${member}/page`,
    `hm://${member}/:profile/extra`,
    `hm://${member}?l`,
    `hm://${member}#block`,
    `https://example.test/hm/${member}`,
    'example.test/page',
    'hm://example.test',
    'ipfs://cid',
    `z6Mk${'0'.repeat(44)}`,
    `${member}/doc`,
  ]) {
    expect(await searchPeople(server, ref, owner, input)).toEqual({rows: [], invalid: true})
  }
  expect(requested).toEqual([])
  expect((await searchPeople(server, ref, owner, member)).rows[0]).toMatchObject({uid: member, name: shortId(member)})
})
test('uses account-mode MentionCandidates, suppressing non-account, unrelated and duplicate results', async () => {
  mockApi((method, q) => {
    expect(method).toBe('MentionCandidates')
    expect(Object.fromEntries(q)).toEqual({mode: 'account', query: 'Ana', siteUid: owner, perspectiveAccountUid: owner})
    const hit = {type: 'account', id: {uid: member}, title: 'Friend', publicName: 'Ana Scott', icon: 'ipfs://test-icon'}
    return [
      hit,
      hit,
      {...hit, type: 'document'},
      {...hit, id: {uid: 'fake'}},
      {...hit, id: {uid: writer, path: ['page']}},
      {...hit, id: {uid: other}, title: 'Other', publicName: 'Other'},
    ]
  })
  expect(await searchPeople(server, ref, owner, ' Ana ')).toEqual({
    rows: [{uid: member, name: 'Friend', icon: server + '/hm/api/image/test-icon?size=S'}],
    invalid: false,
  })
  mockApi(() => new Response('', {status: 503}))
  await expect(searchPeople(server, ref, owner, 'Ana')).rejects.toThrow()
})

for (const spaceWide of [false, true])
  test(`single signed WRITER publication (${spaceWide ? 'space' : 'path'}) even on duplicate submit`, async () => {
    const current = spaceWide ? owner : ref
    const sent: RequestInit[] = []
    let reads = 0
    mockApi((method, q, init) => {
      if (method === 'PublishBlobs') {
        sent.push(init)
        return {cids: []}
      }
      if (method === 'Account') return {type: 'account-not-found', uid: member}
      if (!spaceWide && q.get('targetId') === `hm://${owner}`) {
        expect(method).toBe('ListDocumentCollaborators')
        return {...list(), members: [memberRow(member)]}
      }
      expect(q.get('targetId')).toBe(`hm://${current}`)
      if (method === 'ListCapabilities') return {capabilities: []}
      reads++
      return {
        ...list(),
        members: spaceWide ? [memberRow(member)] : [],
        grantedCapabilities: sent.length ? [cap(member, spaceWide ? [] : page)] : [],
      }
    })
    const keys = store()
    const submit = () => grantWriter(keys, server, current, owner, member, ts + 0.5)
    expect((await Promise.all([submit(), submit()])).map((r) => r.status)).toEqual(['granted', 'granted'])
    expect(sent).toHaveLength(1)
    expect(reads).toBe(2)
    const init = sent[0]!
    expect(init.method).toBe('POST')
    const {blobs} = decode<{blobs: {data: Uint8Array; cid: string}[]}>(init.body as Uint8Array)
    expect(blobs).toHaveLength(1)
    const {cid, data} = blobs[0]!
    expect(cidFromBytes(data).toString()).toBe(cid)
    expect(verifyBlob(data)).toBe(true)
    const blob = decode<Record<string, any>>(data)
    expect({
      ...blob,
      signer: base58btc.encode(blob.signer),
      delegate: base58btc.encode(blob.delegate),
      sig: blob.sig.length,
    }).toEqual({
      type: 'Capability',
      signer: owner,
      delegate: member,
      sig: 64,
      role: 'WRITER',
      ts,
      ...(spaceWide ? {} : {path: '/research/lab'}),
    })
  })
test('other identity, absent key, self, invalid recipient and unsafe target cannot read or sign', async () => {
  let calls = 0
  mockApi(() => {
    calls++
    return {}
  })
  for (const [active, recipient, current] of [
    [device, member, ref],
    ['', member, ref],
    [owner, owner, ref],
    [owner, 'fake', ref],
    [owner, member, owner + '/'],
    [owner, member, owner + '//sub'],
    [owner, member, owner + '/page?v=1'],
  ]) {
    expect((await grantWriter(store(), server, current!, active!, recipient!, ts)).status).toBe('failed')
  }
  expect(
    (await grantWriter({get: () => null, set: () => {}, forget: () => {}}, server, ref, owner, member, ts)).status,
  ).toBe('failed')
  expect(calls).toBe(0)
})
test('no signing for device, aliased owner or redirecting recipient; existing Writer is idempotent', async () => {
  for (const scenario of ['device', 'alias owner', 'alias recipient', 'writer']) {
    const posts: string[] = []
    mockApi((method) => {
      if (method === 'ListCapabilities') return {capabilities: []}
      if (method === 'Account') return {type: 'account', ...profile(other)}
      if (method === 'ListDocumentCollaborators')
        return {
          ...list(),
          accounts: {[owner]: profile(scenario === 'alias owner' ? other : owner)},
          grantedCapabilities:
            scenario === 'writer' || scenario === 'device'
              ? [cap(member, page, scenario === 'writer' ? 'writer' : 'agent')]
              : [],
        }
      posts.push(method)
    })
    expect((await grantWriter(store(), server, ref, owner, member, ts)).status).toBe(
      scenario === 'writer' ? 'granted' : 'failed',
    )
    expect(posts).toEqual([])
  }
})
for (const scenario of ['lost-visible', 'lost-absent', 'server-error', 'read-error', 'refused'])
  test(`refreshes without auto-retry after ${scenario}`, async () => {
    let posts = 0,
      reads = 0
    mockApi((method, q) => {
      if (q.get('targetId') === `hm://${owner}`) return list()
      if (method === 'Account') return {type: 'account-not-found', uid: member}
      if (method === 'ListCapabilities') return {capabilities: []}
      if (method === 'PublishBlobs') {
        posts++
        if (scenario.startsWith('lost')) throw Error('connection closed')
        return new Response('', {status: scenario === 'refused' ? 403 : scenario === 'server-error' ? 503 : 200})
      }
      reads++
      if (posts && scenario === 'read-error') throw Error('offline')
      return {...list(), parentCapabilities: posts && scenario === 'lost-visible' ? [cap(member, ['research'])] : []}
    })
    expect((await grantWriter(store(), server, ref, owner, member, ts)).status).toBe(
      scenario === 'lost-visible' ? 'granted' : scenario === 'refused' ? 'failed' : 'uncertain',
    )
    expect([posts, reads]).toEqual([1, 2])
  })

test('changing the active identity during preflight prevents publication even if its owner key remains stored', async () => {
  let active = owner, posts = 0
  mockApi(method => {
    if (method === 'Account') {
      active = device
      return {type: 'account-not-found', uid: member}
    }
    if (method === 'ListCapabilities') return {capabilities: []}
    if (method === 'PublishBlobs') posts++
    return list()
  })
  expect((await grantWriter(store(), server, ref, owner, member, ts, () => active === owner)).status).toBe('failed')
  expect(posts).toBe(0)
})
