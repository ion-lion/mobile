import {afterEach, expect, test} from 'bun:test'
import {nativeViewHref, shortId} from './ids'
import {loadProfileList, relationshipUids} from './profile-lists'

const a = 'z6MkfzKMhF9k1oPaQsShWAg8xJzbWf5kaZgn1MkeZvhcAsmB'
const b = 'z6MktvG6kqNn52qjFnQNpZp731QrrY5hhKHLNu238b7QzaPK'
const c = 'z6MkuBbsB1HbSNXLvJCRCrPhimY6g7tzhr4qvcYKPuSZzhno'
const space = 'z6MkpVa5nMUR5ZaUEyV1SE48KTNbwTuHRd83RwLgMKc4nGU3'
const named = 'z6MkgisVMELvqnsCo3dYmtVpy8PiqPGMVwfAyBWFn84vebq4'

test('public relationship lists distinguish directions and site subscriptions', () => {
  const edges = [
    {account: a, subject: b, subscribe: {profile: true}},
    {account: a, subject: b},
    {account: c, subject: a},
    {account: a, subject: space, subscribe: {site: true}},
    {account: a, subject: named, name: 'Label only', subscribe: {profile: false}},
    {account: named, subject: a, name: 'Their label', subscribe: {profile: false}},
  ]
  expect(relationshipUids(edges, a, 'followers')).toEqual([c])
  expect(relationshipUids(edges, a, 'following')).toEqual([b])
  expect(relationshipUids(edges, a, 'membership')).toEqual([space])
})

test('one contact can represent both a follow and a joined space', () => {
  const edges = [{account: a, subject: b, subscribe: {profile: true, site: true}}]
  expect(relationshipUids(edges, a, 'following')).toEqual([b])
  expect(relationshipUids(edges, a, 'membership')).toEqual([b])
  expect(relationshipUids(edges, a, 'followers')).toEqual([])
})

const server = 'https://seed.example'
const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })
const envelope = (json: unknown) => Response.json({json})
function wire(handler: (url: URL) => Response) {
  const requests: string[] = []
  globalThis.fetch = (async (input: string) => {
    const url = new URL(input)
    requests.push(url.pathname + url.search)
    return handler(url)
  }) as typeof fetch
  return requests
}

test('signed-out followers use the subject endpoint and ignore the follower’s label', async () => {
  const requests = wire(url => url.pathname === '/api/SubjectContacts'
    ? envelope([{subject: a, account: c, name: 'Wrong label'}])
    : envelope({type: 'account', metadata: {name: 'Public C'}}))
  const result = await loadProfileList(server, a, 'followers', '', 'visit-1', 0, server)
  expect(result).toMatchObject({server, uid: a, view: 'followers', viewer: '', visit: 'visit-1', error: ''})
  expect(result.rows).toEqual([{uid: c, title: 'Public C', secondary: shortId(c), avatar: ''}])
  expect(requests).toEqual([`/api/SubjectContacts?__value=${a}`, `/api/Account?id=${c}`])
})

test('only the viewer contact name replaces public names for people', async () => {
  wire(url => {
    if (url.pathname === '/api/Account') return envelope({type: 'account-not-found'})
    return url.searchParams.get('__value') === a
      ? envelope([{account: a, subject: b, name: 'Their label'}])
      : envelope([{account: c, subject: b, name: 'My label'}, {account: c, subject: space, name: 'Unrelated'}])
  })
  const result = await loadProfileList(server, a, 'following', c, 'visit-2', 0, server)
  expect(result.rows).toEqual([{uid: b, title: 'My label', secondary: shortId(b), avatar: ''}])
})

test('a signed-in list uses its own gateway for public rows and only the configured server for viewer labels', async () => {
  const foreign = 'https://other.example'
  const seen: string[] = []
  wire(url => {
    seen.push(url.href)
    if (url.href === `${foreign}/api/AccountContacts?__value=${a}`) {
      return envelope([{account: a, subject: b, name: 'List owner label'}])
    }
    if (url.href === `${foreign}/api/Account?id=${b}`) {
      return envelope({type: 'account', metadata: {name: 'Public B'}})
    }
    if (url.href === `${server}/api/AccountContacts?__value=${c}`) {
      return envelope([{account: c, subject: b, name: 'My label'}])
    }
    return new Response(null, {status: 404})
  })
  const result = await loadProfileList(foreign, a, 'following', c, 'foreign-visit', 0, server)
  expect(seen).toEqual([
    `${foreign}/api/AccountContacts?__value=${a}`,
    `${server}/api/AccountContacts?__value=${c}`,
    `${foreign}/api/Account?id=${b}`,
  ])
  expect(result.rows).toEqual([{uid: b, title: 'My label', secondary: shortId(b), avatar: ''}])
})

test('my own following list does not use labels from a foreign copy of my contacts', async () => {
  const foreign = 'https://other.example'
  const seen: string[] = []
  wire(url => {
    seen.push(url.href)
    if (url.origin === server) return new Response(null, {status: 503})
    return url.pathname === '/api/AccountContacts'
      ? envelope([{account: a, subject: b, name: 'Foreign label'}])
      : envelope({type: 'account', metadata: {name: 'Public B'}})
  })
  const result = await loadProfileList(foreign, a, 'following', a, 'own-visit', 0, server)
  expect(seen).toEqual([
    `${foreign}/api/AccountContacts?__value=${a}`,
    `${server}/api/AccountContacts?__value=${a}`,
    `${foreign}/api/Account?id=${b}`,
  ])
  expect(result.error).toBe('')
  expect(result.rows).toEqual([{uid: b, title: 'Public B', secondary: shortId(b), avatar: ''}])
})

test('spaces retain missing account rows and distinguish unknown count from zero', async () => {
  const requests = wire(url => url.pathname === '/api/AccountContacts'
    ? envelope([{account: a, subject: space, subscribe: {site: true}}, {account: a, subject: b, subscribe: {site: true}}])
    : url.searchParams.get('id') === space
      ? envelope({type: 'account', metadata: {name: 'Space', documentCount: 0}})
      : new Response(null, {status: 503}))
  const result = await loadProfileList(server, a, 'membership', '', 'visit-3', 0, server)
  expect(result.rows).toEqual([
    {uid: space, title: 'Space', secondary: '0 documents', avatar: ''},
    {uid: b, title: shortId(b), secondary: '', avatar: ''},
  ])
  expect(requests.map(url => url.split('?')[0])).toEqual(['/api/AccountContacts', '/api/Account', '/api/Account'])
})

test('relationship HTTP failures are not successful empty lists', async () => {
  wire(() => new Response(null, {status: 503}))
  expect(await loadProfileList(server, a, 'followers', '', 'visit-4', 0, server)).toMatchObject({rows: [], error: "Couldn't load this list."})
  wire(() => envelope([]))
  expect(await loadProfileList(server, a, 'followers', '', 'visit-5', 0, server)).toMatchObject({rows: [], error: ''})
})


test('account list links route natively without treating the account home as Profile', () => {
  for (const view of ['profile', 'membership', 'followers', 'following']) {
    const address = `https://other.example/hm/${a}/:${view}`
    expect(nativeViewHref(address)).toBe(`/a/${a}?bookmark=${encodeURIComponent(address)}&view=${view}&bookmarkServer=https%3A%2F%2Fother.example`)
  }
  expect(nativeViewHref(`hm://${a}`)).toBeNull()
  expect(nativeViewHref(`hm://${a}/some-doc/:followers`)).toBeNull()
})

test('a full gateway page cannot claim to represent the complete relationship set', async () => {
  wire(() => envelope(Array.from({length: 100}, () => ({account: a, subject: b, subscribe: {profile: true}}))))
  const page = await loadProfileList(server, a, 'membership', '', 'visit', 0, server)
  expect(page.rows).toEqual([])
  expect(page.capped).toBe(true)
})
