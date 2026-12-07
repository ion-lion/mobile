import {afterEach, expect, spyOn, test} from 'bun:test'
import {loadSearchGo, searchHits, searchText} from '../search-go'

const server = 'https://search.test'
const site = 'z6MkpVa5nMUR5ZaUEyV1SE48KTNbwTuHRd83RwLgMKc4nGU3'
let fetchSpy: ReturnType<typeof spyOn> | undefined
afterEach(() => {
  fetchSpy?.mockRestore()
  fetchSpy = undefined
})

const entities = [
  // A title match: the Search API cuts the title short; the last parent name is the whole title.
  {
    type: 'title',
    id: {id: `hm://${site}/mobile/design/seed-browser`},
    title: 'Seed Browser — the redesign directio',
    parentNames: ['Ion', 'Mobile', 'Design', 'Seed Browser — the redesign direction'],
  },
  {type: 'document', id: {id: `hm://${site}/ion/work`}, title: 'Work', parentNames: ['Ion', 'Ion — Seed Agent']},
  {type: 'profile', id: {id: `hm://${site}`}, title: 'Ion', parentNames: []},
  {
    type: 'comment',
    id: {id: `hm://${site}/ion/work`},
    commentId: `${site}/z6Ko`,
    title: 'Looks good',
    parentNames: ['Ion'],
  },
  // Duplicates and unusable rows are dropped.
  {type: 'document', id: {id: `hm://${site}/ion/work`}, title: 'Work', parentNames: ['Ion']},
  {type: 'document', id: {id: 'not-a-seed-id'}, title: 'Broken', parentNames: []},
  {type: 'document', id: {id: `hm://${site}/empty`}, title: '  ', parentNames: []},
]

test('only typed words are searched: links with a scheme and single letters are not', () => {
  expect(searchText('  seed browser ')).toBe('seed browser')
  expect(searchText('hyper.media')).toBe('')
  expect(searchText('x')).toBe('')
  expect(searchText('hm://z6Mk/doc')).toBe('')
  expect(searchText('https://hyper.media/x')).toBe('')
})

test('no address, even a bare host, reaches Search or metadata lookup', async () => {
  fetchSpy = spyOn(globalThis, 'fetch')
  for (const link of [
    'localhost', 'localhost:1234', 'intranet/private', '//intranet', 'person@host', 'example.org',
    'https://private.test/token', 'hm://site/path', 'custom:secret', '127.0.0.1', '[::1]',
    'hyper.media/protocol/documents', 'example.com?q=secret', 'hyper.media/x?v=1#blk[0:4]', 'a.b#frag',
  ]) {
    expect(await loadSearchGo(server, link)).toEqual({server, query: '', hits: [], error: ''})
  }
  expect(fetchSpy).not.toHaveBeenCalled()
})

test('results read as Document, Profile or Comment with their place, whole titles, no duplicates', () => {
  const hits = searchHits(entities)
  expect(new Set(hits.map(h => h.rowId)).size).toBe(hits.length)
  expect(hits.map(({rowId, ...row}) => row)).toEqual([
    {
      kind: 'Doc',
      url: `hm://${site}/mobile/design/seed-browser`,
      title: 'Seed Browser — the redesign direction',
      detail: 'Document · Ion › Design',
    },
    {kind: 'Doc', url: `hm://${site}/ion/work`, title: 'Work', detail: 'Document · Ion › Ion — Seed Agent'},
    {kind: 'Person', url: `hm://${site}`, title: 'Ion', detail: 'Profile'},
    {kind: 'Comment', url: `hm://${site}/ion/work`, title: 'Looks good', detail: 'Comment · Ion'},
  ])
})

test('typed words ask the Search API once and keep the query and server in the answer', async () => {
  const asked: string[] = []
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input))
    asked.push(`${url.pathname}?${url.searchParams.get('query')}`)
    return Response.json({json: {entities, searchQuery: 'seed browser', nextPageToken: ''}})
  })
  const answer = await loadSearchGo(server, 'seed browser')
  expect(asked).toEqual(['/api/Search?seed browser', '/api/ResourceMetadata?null', '/api/ResourceMetadata?null'])
  expect(answer.server).toBe(server)
  expect(answer.query).toBe('seed browser')
  expect(answer.hits).toHaveLength(4)
  expect(answer.error).toBe('')
})

test('a link never reaches the network, and a failed search says so without results', async () => {
  let calls = 0
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async () => {
    calls++
    return new Response('down', {status: 503})
  })
  expect(await loadSearchGo(server, 'https://hyper.media/protocol')).toEqual({
    server,
    query: '',
    hits: [],
    error: '',
  })
  expect(calls).toBe(0)
  const failed = await loadSearchGo(server, 'seed')
  expect(calls).toBe(1)
  expect(failed.hits).toEqual([])
  expect(failed.error).toBe('The server answered 503.')
})

test('enrich displayed documents only, preserving order, addresses and fallback on failure', async () => {
  const doc = (path: string, type?: string) => ({type: 'document', title: path, id: {id: `hm://${site}/${path}`},
    ...(type ? {metadata: {type: `hm://hyper.media/${type}`}} : {})})
  const rows = [doc('crm', 'app'), doc('agent', 'agent'), doc('historical?v=old'), doc('run'), doc('wake'), doc('down'), doc('plain'), doc('over-limit')]
  const requests: string[] = []
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async input => {
    const url = new URL(String(input))
    expect(url.origin).toBe(server)
    if (url.pathname === '/api/Search') return Response.json({json: {entities: rows}})
    const id = url.searchParams.get('id')!
    requests.push(id)
    if (id.endsWith('/down')) return new Response(null, {status: 503})
    const type = id.endsWith('/run') ? 'tool' : id.endsWith('/wake') ? 'trigger' : 'page'
    return Response.json({json: {id: {id}, metadata: {type: `hm://hyper.media/${type}`}}})
  })
  const answer = await loadSearchGo(server, 'find')
  expect(requests).toEqual(rows.slice(3, 7).map(r => r.id.id))
  expect(answer.hits.map(h => h.url)).toEqual(rows.map(r => r.id.id))
  expect(answer.hits.map(h => h.detail)).toEqual(['App', 'Document', 'Document', 'Tool', 'Trigger', 'Document', 'Document', 'Document'])
  expect(answer.error).toBe('')
})
