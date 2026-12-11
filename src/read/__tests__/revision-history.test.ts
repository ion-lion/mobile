import {afterEach, expect, spyOn, test} from 'bun:test'
import {fetchDocPage} from '../load'
import {uid, id, pinned, latest, genesis, revisionFixture} from '../../../tools/test-server/revision-fixture'

const site = 'https://chosen.example:8443'
const view = `${site}/hm/${uid}/revision-fixture/:activity/versions`
const configured = 'https://configured.invalid'
let restore: (() => void) | undefined
afterEach(() => {restore?.(); restore = undefined})

function serve(edit?: (name: string, r: any) => Response | void, pin = pinned, origin = site) {
  const reads: URL[] = []
  const spy = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const u = new URL(String(input))
    reads.push(u)
    expect(u.origin).toBe(origin)
    expect(init).toMatchObject({method: 'GET', credentials: 'omit', redirect: 'manual'})
    expect(u.searchParams.get(u.pathname === '/api/Resource' ? 'id' : 'targetId')).toBe(`${id}?v=${pin}`)
    const fixtureUrl = new URL(u)
    fixtureUrl.searchParams.set(u.pathname === '/api/Resource' ? 'id' : 'targetId', `${id}?v=${pinned}`)
    const fixture = revisionFixture(fixtureUrl)
    if (!fixture) throw Error('Unexpected request')
    const r = await fixture.json()
    return edit?.(u.pathname, r.json) ?? Response.json(r)
  })
  restore = () => spy.mockRestore()
  return reads
}

test('direct pinned history uses only the named gateway and shows the selected ancestry', async () => {
  const reads = serve()
  const address = `${view}?%76=${pinned}`
  const page = await fetchDocPage(configured, address)
  expect(page).toMatchObject({error: '', title: 'Revision history', version: pinned, exactUrl: address, shareUrl: address, shareAsUrl: true,
    server: site, blocks: [], children: [], commentRows: [], attributeRows: [], bookmarkUrl: '', dirHref: ''})
  expect(page.revisionRows.map(({id, head, message}) => ({id, head, message}))).toEqual([
    {id: pinned, head: true, message: 'Archived observation'},
    {id: genesis, head: false, message: 'First observation'},
  ])
  expect(reads.map(u => u.pathname)).toEqual(['/api/Resource', '/api/ListChanges'])
})

test('history shares verbatim text when URL serialization would change the submitted address', async () => {
  serve(undefined, pinned, 'https://chosen.example')
  const address = `HTTPS://CHOSEN.EXAMPLE:443/hm/${uid}/revision-fixture/:activity/versions?%76=${pinned}`
  const page = await fetchDocPage(configured, address)
  expect(page).toMatchObject({error: '', shareAsUrl: false, shareUrl: address, exactUrl: address})
})

test('a reordered multi-head response keeps both branches and their shared parent once', async () => {
  const pin = `${pinned}.${latest}`
  serve((name, r) => {
    if (name.endsWith('Resource')) r.id.version = r.document.version = `${latest}.${pinned}`
    else r.changes[0].deps = [genesis]
  }, pin)
  const page = await fetchDocPage(configured, `${view}?v=${pin}`)
  expect(page.error).toBe('')
  expect(page.version).toBe(pin)
  expect(page.revisionRows.map(r => [r.id, r.head])).toEqual([[latest, true], [pinned, true], [genesis, false]])
})

const incomplete = 'The server did not return a complete history for this version.'
const wrongVersion = 'The server did not return the requested document version.'
for (const [mode, message, count] of [
  ['missing parent', incomplete, 2],
  ['cycle', incomplete, 2],
  ['duplicate index row', incomplete, 2],
  ['wrong document', 'The server did not return the requested document.', 1],
  ['wrong revision', wrongVersion, 1],
  ['missing response pin', wrongVersion, 1],
  ['unavailable', 'The requested document version is unavailable on this server.', 1],
  ['resource redirect', 'The selected server redirected the requested document.', 1],
  ['HTTP error', 'The server answered 503.', 2],
  ['HTTP redirect', 'The selected server redirected the history request.', 2],
  ['unreadable', 'The server sent something unreadable.', 2],
  ['offline', "Couldn't reach the server.", 2],
] as const) test(`${mode} fails truthfully without substituting document or partial rows`, async () => {
  const reads = serve((name, r) => {
    if (name.endsWith('Resource')) {
      if (mode === 'wrong document') r.document.path = '/other'
      if (mode === 'wrong revision') r.document.version = latest
      if (mode === 'missing response pin') delete r.id.version
      if (mode === 'unavailable') r.type = 'not-found'
      if (mode === 'resource redirect') r.type = 'redirect'
    } else {
      if (mode === 'missing parent') r.changes.pop()
      if (mode === 'cycle') r.changes[1].deps = [pinned]
      if (mode === 'duplicate index row') r.changes.push(r.changes[1])
      if (mode === 'HTTP error') return new Response(null, {status: 503})
      if (mode === 'HTTP redirect') return Response.redirect('https://other.invalid/')
      if (mode === 'unreadable') return new Response('<html>not JSON</html>')
      if (mode === 'offline') throw new TypeError('network error')
    }
  })
  const address = `${view}?%76=${pinned}`
  const page = await fetchDocPage(configured, address)
  expect(page).toMatchObject({error: message, shareUrl: address, server: site, revisionRows: [], blocks: []})
  expect(reads.length).toBe(count)
})

test('unsupported history qualifiers keep the exact address and never fetch a different view', async () => {
  const reads = serve()
  for (const suffix of ['', `?v=${pinned}&sort=desc`, `?v=${pinned}#part`, `?v=${pinned}&l`]) {
    const page = await fetchDocPage(configured, view + suffix)
    expect(page).toMatchObject({shareUrl: view + suffix, revisionRows: [], blocks: []})
    expect(page.error).toContain('cannot')
  }
  expect(reads).toEqual([])
})
