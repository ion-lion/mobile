import {afterEach, expect, spyOn, test} from 'bun:test'
import {fetchDocPage} from '../load'
import {uid, id, pinned, latest, genesis, revisionFixture} from '../../../tools/test-server/revision-fixture'

const site = 'https://chosen.example:8443'
const view = `${site}/hm/${uid}/revision-fixture/:activity/versions`
let restore: (() => void) | undefined
afterEach(() => {restore?.()})
function serve(edit?: (name: string, r: any) => void) {
  const reads: string[] = []
  const spy = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const u = new URL(String(input))
    reads.push(String(u))
    expect(u.origin).toBe(site)
    expect(init).toMatchObject({method: 'GET', credentials: 'omit', redirect: 'error'})
    const fixture = revisionFixture(u)
    if (!fixture) throw Error('Unexpected request')
    const r = await fixture.json()
    edit?.(u.pathname, r.json)
    return Response.json(r)
  })
  restore = () => spy.mockRestore()
  return reads
}
for (const pin of [true, false]) test(`direct history, ${pin ? 'pinned' : 'latest'}`, async () => {
  const reads = serve()
  const address = view + (pin ? `?%76=${pinned}` : '')
  const page = await fetchDocPage('https://configured.invalid', address)
  expect(page).toMatchObject({error: '', title: 'Revision history', shareUrl: address, server: site, blocks: [], children: []})
  expect(page.revisionRows.map(r => r.id)).toEqual(pin ? [pinned, genesis] : [latest, pinned, genesis])
  expect(page.revisionRows.filter(r => r.head).map(r => r.id)).toEqual([pin ? pinned : latest])
  expect(reads.map(s => { const u = new URL(s); return [u.pathname, Array.from(u.searchParams.values())[0]] })).toEqual([
    ['/api/Resource', pin ? `${id}?v=${pinned}` : id], ['/api/ListChanges', `${id}?v=${pin ? pinned : latest}`],
  ])
})
for (const mode of ['missing parent', 'cycle', 'wrong document', 'wrong revision']) test(mode + ' fails without partial rows', async () => {
  const reads = serve((name, r) => {
    if (name.endsWith('Resource') && mode === 'wrong document') r.document.path = '/other'
    if (name.endsWith('Resource') && mode === 'wrong revision') r.document.version = latest
    if (r.changes && mode === 'missing parent') r.changes.pop()
    if (r.changes && mode === 'cycle') r.changes[1].deps = [pinned]
  })
  const address = `${view}?v=${pinned}`
  const page = await fetchDocPage(site, address)
  expect(page.error).not.toBe('')
  expect(page).toMatchObject({shareUrl: address, revisionRows: [], blocks: []})
  expect(reads.length).toBe(mode.startsWith('wrong') ? 1 : 2)
})
test('unsupported history qualifiers keep the exact address without loading another view', async () => {
  const reads = serve()
  for (const suffix of ['?sort=desc', '#part', `?v=${pinned}&l`]) {
    const page = await fetchDocPage(site, view + suffix)
    expect(page.error).toContain('cannot')
    expect(page.shareUrl).toBe(view + suffix)
  }
  expect(reads).toEqual([])
})
