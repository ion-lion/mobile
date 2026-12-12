import {expect, test} from 'bun:test'
import {createRead15Fixture, fixtureUid} from './read15'
import {loadDoc, loadDirectory, loadAuthor, forgetAll} from '../../src/read/load'
import {loadDiscussions, forget} from '../../src/discuss/load'
import {apiUrl} from '../../src/read/client'
import {loadPeople} from '../../src/read/people'
import {bookmarkExamples} from '../../src/read/bookmarks'
import {bookmarkShelf, bookmarkSources} from '../../src/read/bookmark-reader'
import type {Storage, Store} from '../../app.contract.d.ts'

const base = 'http://127.0.0.1:4791'
const request = (path: string, method = 'GET') => new Request(base + path, {method})

// A fresh install's Start shelf holds the example bookmarks, and Start asks the current server for each site's name and
// icon. Tests that point the app at this fixture assert that it rejected nothing, so it answers those reads.
test("a fresh shelf's site marks are read from the fixture without a rejected request", async () => {
  const fixture = createRead15Fixture()
  const server = Bun.serve({hostname: '127.0.0.1', port: 0, fetch: fixture.handle})
  const origin = `http://127.0.0.1:${server.port}`
  try {
    const sites = [...new Set(bookmarkShelf('', [], []).items.flatMap((item) => (item.siteId ? [item.siteId] : [])))]
    expect(sites).toEqual([...new Set(bookmarkExamples.map((b) => new URL(b.url).host))])
    const marks = await bookmarkSources.readBookmarkMarks!([origin, sites], {} as Store, {} as Storage)
    expect(marks.marks.map((m) => m.name)).toEqual(sites.map(() => 'Seed Hypermedia'))
    expect(fixture.snapshot()).toMatchObject({writes: 0, unknown: 0, rejected: 0, sideEffects: 0})
  } finally {
    server.stop(true)
  }
})

test('fixture matches actual document, embed, directory, profile and comment loaders', async () => {
  const fixture = createRead15Fixture()
  const server = Bun.serve({hostname: '127.0.0.1', port: 0, fetch: fixture.handle})
  const origin = `http://127.0.0.1:${server.port}`
  try {
    const home = await loadDoc(origin, '')
    expect(home.error).toBe('')
    expect(home.title).toBe('READ15 fixture space')
    const mobile = await loadDoc(origin, `${fixtureUid}/mobile`)
    expect(mobile.error).toBe('')
    expect(JSON.stringify(mobile.blocks)).toContain('Clerk')
    for (const [path, title, kind] of [
      ['ion', 'Clerk', 'Agent'],
      ['apps/crm', 'CRM', 'App'],
    ] as const) {
      const page = await loadDoc(origin, `${fixtureUid}/${path}`)
      expect([page.error, page.title, page.publicationKind]).toEqual(['', title, kind])
    }
    const directory = await loadDirectory(origin, fixtureUid)
    expect(directory.error).toBe('')
    expect(directory.items.map((i) => i.kind)).toEqual(['Document', 'Agent', 'App', 'Collection', 'Document'])
    expect((await loadAuthor(origin, fixtureUid)).error).toBe('')
    const discussions = await loadDiscussions(origin, [fixtureUid, `${fixtureUid}/mobile`])
    expect(discussions.map((d) => [d.error, d.count])).toEqual([
      ['', 0],
      ['', 6],
    ])
    // The newest thread (by its latest reply) comes first, with its two replies.
    expect(discussions[1]!.threads.map((t) => t.replies)).toEqual([2, 0, 0, 0])
    expect(fixture.snapshot()).toMatchObject({writes: 0, unknown: 0, rejected: 0, sideEffects: 0})
  } finally {
    forgetAll(origin)
    forget(origin)
    server.stop(true)
  }
})

test('the export walkthrough fixture serves a pinned revision and both media files', async () => {
  const fixture = createRead15Fixture()
  const ref = `hm://${fixtureUid}/export-sample`
  const read = (id: string) => fixture.handle(new Request(apiUrl(base, 'Resource', {id})))
  const {json: {document}} = await (await read(ref)).json()
  expect(document.metadata.name).toBe('Field notes')
  expect(document.version).toMatch(/^bafy/)
  expect(await (await read(`${ref}?v=${document.version}`)).json()).toEqual({json: {type: 'document', document}})
  const image = await fixture.handle(new Request(document.content[1].block.link))
  expect(image.headers.get('Content-Type')).toBe('image/png')
  expect(new Uint8Array(await image.arrayBuffer()).slice(0, 4)).toEqual(Uint8Array.of(137, 80, 78, 71))
  const file = await fixture.handle(new Request(document.content[2].block.link))
  expect(await file.text()).toBe('Fixture attachment.\n')
  expect(fixture.snapshot()).toMatchObject({writes: 0, unknown: 0, rejected: 0})
  expect((await read(`${ref}?v=other`)).status).toBe(404)
})

test('People can read the fixture root and children without side effects', async () => {
  const fixture = createRead15Fixture()
  const server = Bun.serve({hostname: '127.0.0.1', port: 0, fetch: fixture.handle})
  const origin = `http://127.0.0.1:${server.port}`
  try {
    for (const path of ['', '/mobile', '/export-sample']) {
      const people = await loadPeople(origin, `${fixtureUid}${path}`)
      expect(people.rows.map(({uid, role}) => ({uid, role}))).toEqual([{uid: fixtureUid, role: 'Publisher'}])
    }
    expect(fixture.snapshot()).toMatchObject({get: 8, writes: 0, unknown: 0, rejected: 0, sideEffects: 0})
  } finally {
    server.stop(true)
  }
})

test('People routes reject non-fixture and malformed targets and do not accept writes', async () => {
  const fixture = createRead15Fixture()
  for (const method of ['ListDocumentCollaborators', 'ListCapabilities']) {
    for (const targetId of [undefined, 'hm://other/mobile', `hm://${fixtureUid}/missing`, `hm://${fixtureUid}/mobile?v=other`]) {
      const url = apiUrl(base, method, {targetId})
      expect((await fixture.handle(new Request(url))).status).toBe(404)
    }
    const url = apiUrl(base, method, {targetId: `hm://${fixtureUid}/mobile`})
    expect((await fixture.handle(new Request(url, {method: 'POST'}))).status).toBe(405)
  }
  expect(fixture.snapshot()).toMatchObject({get: 8, writes: 2, unknown: 0, rejected: 10, sideEffects: 2})
})

test('strict allowlist meters unknown GETs, writes and attempted side effects without forwarding', async () => {
  const f = createRead15Fixture()
  expect((await f.handle(request('/api/Resource?id=hm://other/mobile'))).status).toBe(404)
  expect((await f.handle(request('/api/Query?includes=bad'))).status).toBe(400)
  expect((await f.handle(request('/api/Account?id=other'))).status).toBe(404)
  expect((await f.handle(request('/api/PublishBlobs', 'POST'))).status).toBe(405)
  expect((await f.handle(request('/dev/sessions'))).status).toBe(404)
  expect((await f.handle(request('/hm/api/notify/notifications'))).status).toBe(404)
  expect((await f.handle(request('/api/Resource', 'DELETE'))).status).toBe(405)
  expect((await f.handle(request('/hm/api/config', 'OPTIONS'))).status).toBe(204)
  const before = f.snapshot()
  expect(before).toMatchObject({total: 8, get: 5, writes: 2, unknown: 3, rejected: 7, sideEffects: 4})
  expect(before.byRequest['GET /dev/sessions']).toBe(1)
  expect(await (await f.handle(request('/_counts'))).json()).toEqual(before)
  expect(f.snapshot()).toEqual(before)
  expect((await f.handle(request('/_counts', 'POST'))).status).toBe(405)
  expect(f.snapshot().writes).toBe(3)
})

test('query is scoped by UID, parent and traversal mode; counters are independent', async () => {
  const f = createRead15Fixture(),
    second = createRead15Fixture('secondary')
  const query = async (space: string, path: string, mode: string) => {
    const response = await f.handle(new Request(apiUrl(base, 'Query', {includes: [{space, path, mode}]})))
    return {status: response.status, body: await response.json()}
  }
  expect((await query(fixtureUid, '', 'Children')).body.json.results.map((r: any) => r.path.join('/'))).toEqual([
    'mobile',
    'ion',
    'issues',
  ])
  expect((await query(fixtureUid, '/apps', 'Children')).body.json.results[0].metadata.name).toBe('CRM')
  expect((await query(fixtureUid, '', 'AllDescendants')).body.json.results).toHaveLength(4)
  expect((await query('other', '', 'AllDescendants')).status).toBe(404)
  expect((await query(fixtureUid, '/missing', 'Children')).status).toBe(404)
  expect((await query(fixtureUid, '', 'Unsupported')).status).toBe(400)
  expect(second.snapshot().total).toBe(0)
  const metadata = await f.handle(new Request(apiUrl(base, 'ResourceMetadata', {id: `hm://${fixtureUid}/ion`})))
  expect(await metadata.json()).toEqual({json: {metadata: {name: 'Clerk', type: 'hm://hyper.media/agent'}}})
  expect(metadata.headers.get('Access-Control-Allow-Origin')).toBe('*')
})

test('injected outage fails only the next directory read and is counted separately', async () => {
  const f = createRead15Fixture()
  const query = (mode: string) => new Request(apiUrl(base, 'Query', {includes: [{space: fixtureUid, path: '', mode}]}))
  f.failNextDirectory()
  expect((await f.handle(query('Children'))).status).toBe(200)
  expect((await f.handle(query('AllDescendants'))).status).toBe(503)
  expect((await f.handle(query('AllDescendants'))).status).toBe(200)
  expect(f.snapshot()).toMatchObject({total: 3, get: 3, rejected: 1, injectedFailures: 1, unknown: 0, writes: 0})
})
