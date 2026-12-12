import {afterEach, expect, test} from 'bun:test'
import {decode} from '../crypto/cbor'
import {sources} from './sources'

const server = 'https://seed.example'
const owner = 'owner-uid'
const saved = (visit = 7) => sources.contactsLoad([server, owner, 'saved', visit])
const all = (account = owner) => sources.contactsLoad([server, account, 'all', 8])
const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

function wire(handler: (url: URL, init?: RequestInit) => Response | Promise<Response>) {
  const requests: URL[] = []
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = new URL(input)
    requests.push(url)
    return handler(url, init)
  }) as typeof fetch
  return requests
}

const envelope = (json: unknown) => Response.json({json})
const record = (subject: string, name = '', subscribe?: {profile?: boolean; site?: boolean}, account = owner) => ({
  id: `record-${subject}`,
  subject,
  name,
  subscribe,
  account,
  signer: account,
})
const account = (id: string, name: string, icon?: string) =>
  envelope({type: 'account', id: {uid: id}, metadata: {name, icon}})

function pageRequest(init?: RequestInit) {
  expect(init?.method).toBe('POST')
  expect(new Headers(init?.headers).get('Content-Type')).toBe('application/cbor')
  return decode(init?.body as Uint8Array)
}

test('Saved joins named and followed accounts once, independent of directory and bookmarks', async () => {
  const unknown = 'z6MkUnknownIdentityhXyZ'
  const requests = wire((url, init) => {
    expect(init?.method ?? 'GET').toBe('GET')
    if (url.pathname === '/api/AccountContacts') {
      expect(url.search).toBe(`?__value=${owner}`)
      return envelope([
        record('both', '', {profile: true}),
        record('both', 'Moe'),
        record('both', 'Old name'),
        record('only-named', '  Anna ', {site: true}),
        record('only-followed', '', {profile: true}),
        record('site-only', '', {site: true}),
        record('foreign', 'Not mine', {profile: true}, 'another'),
        record(unknown), // Legacy implicit profile subscription, no visible metadata.
      ])
    }
    expect(url.pathname).toBe('/api/Account')
    const id = url.searchParams.get('id')!
    switch (id) {
      case 'both':
        return account(id, 'Public Both', 'ipfs://photo-cid')
      case 'only-named':
        return account(id, 'Public Named', 'https://images.example/named.jpg')
      case 'only-followed':
        return account(id, 'Brian', 'unsupported://x')
      case unknown:
        return envelope({type: 'account-not-found', uid: id})
      default:
        throw new Error(`Unexpected profile lookup: ${id}`)
    }
  })

  const result = await saved()
  expect(result).toMatchObject({server, owner, scope: 'saved', visit: 7, error: ''})
  expect(result.rows).toEqual([
    {
      id: 'only-named',
      publicName: 'Public Named',
      contactName: 'Anna',
      avatar: 'https://images.example/named.jpg',
      shortId: 'only-named',
      displayName: 'Anna',
    },
    {
      id: 'only-followed',
      publicName: 'Brian',
      contactName: '',
      avatar: '',
      shortId: 'only-f…owed',
      displayName: 'Brian',
    },
    {
      id: 'both',
      publicName: 'Public Both',
      contactName: 'Moe',
      avatar: `${server}/hm/api/image/photo-cid?size=S`,
      shortId: 'both',
      displayName: 'Moe',
    },
    {id: unknown, publicName: '', contactName: '', avatar: '', shortId: 'z6MkUn…hXyZ', displayName: 'z6MkUn…hXyZ'},
  ])
  expect(requests.map((url) => url.pathname)).toEqual([
    '/api/AccountContacts',
    '/api/Account',
    '/api/Account',
    '/api/Account',
    '/api/Account',
  ])
})

test('All traverses the directory with an opaque cursor, displays public names and keeps aliases available for local filtering', async () => {
  let seen = 0
  const cursor = '+/some-page=='
  const page1 = {pageSize: 100, sortOptions: {attribute: 'NAME', descending: true}}
  const requests = wire((url, init) => {
    if (url.pathname === '/api/AccountContacts') {
      return envelope([record('a', 'Private Alias'), record('not-in-directory', 'Local only')])
    }
    expect(url.pathname).toBe('/api/ListAccounts')
    expect(url.search).toBe('')
    if (seen++ === 0) {
      expect(pageRequest(init)).toEqual(page1)
      return Response.json({
        accounts: [
          {id: 'z', profile: {name: 'Zed'}},
          {id: 'b', profile: {name: 'echo'}},
          {id: 'agent-key', aliasAccount: 'b'},
        ],
        nextPageToken: cursor,
      })
    }
    expect(pageRequest(init)).toEqual({...page1, pageToken: cursor})
    return Response.json({
      accounts: [
        {id: 'a', profile: {name: 'Echo'}, homeDocumentInfo: {metadata: {name: 'Not the profile'}}},
        {id: 'b', profile: {icon: 'ipfs://extra-icon'}},
        {id: 'bookmark-only', profile: {name: 'Another person'}},
        {id: 'unknown'},
      ],
    })
  })

  const result = await all()
  expect(result).toMatchObject({server, owner, scope: 'all', visit: 8, error: ''})
  expect(result.rows.map(({id, displayName}) => [id, displayName])).toEqual([
    ['bookmark-only', 'Another person'],
    ['a', 'Echo'],
    ['b', 'echo'],
    ['unknown', 'unknown'],
    ['z', 'Zed'],
  ])
  expect(result.rows[2]?.avatar).toBe(`${server}/hm/api/image/extra-icon?size=S`)
  expect(requests).toHaveLength(3)
  expect(requests.every((url) => !url.href.includes('Alias'))).toBe(true)
})

test('an anonymous identity makes no Saved requests and can load an empty All directory', async () => {
  const requests = wire((url) => {
    expect(url.pathname).toBe('/api/ListAccounts')
    return Response.json({}) // Protobuf JSON omits its empty repeated fields.
  })
  expect(await sources.contactsLoad([server, '', 'saved', 1])).toEqual({
    server,
    owner: '',
    scope: 'saved',
    visit: 1,
    rows: [],
    partial: false,
    error: '',
  })
  expect(requests).toHaveLength(0)
  expect(await all('')).toEqual({server, owner: '', scope: 'all', visit: 8, rows: [], partial: false, error: ''})
  expect(requests).toHaveLength(1)
})

test('separate owner/server/visit keys survive overlapping source calls with no alias cache', async () => {
  let release!: (response: Response) => void
  const pending = new Promise<Response>((resolve) => {
    release = resolve
  })
  wire((url) => {
    expect(url.pathname).toBe('/api/AccountContacts')
    return url.origin === server ? pending : envelope([])
  })
  const old = saved()
  const next = await sources.contactsLoad(['https://elsewhere.example', 'new owner', 'saved', 12])
  release(envelope([]))
  expect(next).toEqual({
    server: 'https://elsewhere.example',
    owner: 'new owner',
    scope: 'saved',
    visit: 12,
    rows: [],
    partial: false,
    error: '',
  })
  expect(await old).toEqual({server, owner, scope: 'saved', visit: 7, rows: [], partial: false, error: ''})
})

test('a later-page network failure returns an error and no partial rows; retry starts at page one', async () => {
  let fail = true
  let page1Requests = 0
  wire((url, init) => {
    expect(url.pathname).toBe('/api/ListAccounts')
    const {pageToken} = pageRequest(init) as {pageToken?: string}
    if (!pageToken) {
      page1Requests++
      return Response.json({accounts: [{id: 'a'}], nextPageToken: 'next'})
    }
    if (fail) throw new Error('socket closed')
    return Response.json({accounts: [{id: 'b'}]})
  })
  expect(await all('')).toMatchObject({rows: [], error: "Couldn't load contacts."})
  fail = false
  const retry = await sources.contactsLoad([server, '', 'all', 9])
  expect(retry.rows.map((row) => row.id)).toEqual(['a', 'b'])
  expect(retry).toMatchObject({visit: 9, error: ''})
  expect(page1Requests).toBe(2)
})

test('invalid directory bodies and looping continuation tokens cannot masquerade as emptiness', async () => {
  wire(() => Response.json({error: 'query failed'}))
  expect(await all('')).toMatchObject({rows: [], error: "Couldn't load contacts."})
  const requests = wire(() => Response.json({accounts: [{id: 'a'}], nextPageToken: 'repeat'}))
  expect(await all('')).toMatchObject({rows: [], error: "Couldn't load contacts."})
  expect(requests).toHaveLength(2)
})

test('failed identity and profile reads do not report success', async () => {
  wire(() => new Response(null, {status: 503}))
  expect(await saved()).toMatchObject({rows: [], error: "Couldn't load contacts."})
  wire((url) =>
    url.pathname === '/api/AccountContacts'
      ? envelope([record('followed', '', {profile: true})])
      : new Response(null, {status: 503}),
  )
  expect(await saved()).toMatchObject({rows: [], error: "Couldn't load contacts."})
})

test('a full AccountContacts page lists its contacts as partial in Saved and still loads All', async () => {
  const subjects = Array.from({length: 100}, (_, i) => `contact-${String(i).padStart(3, '0')}`)
  wire((url) => {
    if (url.pathname === '/api/AccountContacts') return envelope(subjects.map((id) => record(id, `Name ${id}`)))
    if (url.pathname === '/api/Account') return account(url.searchParams.get('id')!, '')
    expect(url.pathname).toBe('/api/ListAccounts')
    return Response.json({accounts: [{id: 'contact-000', profile: {name: 'Public zero'}}, {id: 'stranger'}]})
  })
  const savedPage = await saved()
  expect(savedPage).toMatchObject({error: '', partial: true})
  expect(savedPage.rows).toHaveLength(100)
  expect(savedPage.rows[0]).toMatchObject({id: 'contact-000', displayName: 'Name contact-000'})
  const allPage = await all()
  expect(allPage).toMatchObject({error: '', partial: false})
  expect(allPage.rows.map((r) => [r.id, r.contactName])).toEqual([
    ['contact-000', 'Name contact-000'],
    ['stranger', ''],
  ])
})

test('a Saved list shorter than a page is complete', async () => {
  wire((url) =>
    url.pathname === '/api/AccountContacts'
      ? envelope(Array.from({length: 99}, (_, i) => record(`contact-${i}`, `Name ${i}`)))
      : account(url.searchParams.get('id')!, ''),
  )
  expect(await saved()).toMatchObject({error: '', partial: false})
})
