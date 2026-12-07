import {afterEach, expect, spyOn, test} from 'bun:test'
import {loadSearchGo, looksAddress, searchHits, searchText} from '../search-go'
import {openSite} from '../open-site'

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
  expect(searchText('hyper.media')).toBe('hyper.media')
  expect(searchText('x')).toBe('')
  expect(searchText('hm://z6Mk/doc')).toBe('')
  expect(searchText('https://hyper.media/x')).toBe('')
})

test('a schemeless address, single-label hosts included, is searched only as a bare dotted hostname', async () => {
  expect(searchText('hyper.media')).toBe('hyper.media')
  for (const link of ['hyper.media/protocol/documents', 'example.com?q=secret', 'hyper.media/x?v=1#blk[0:4]', 'a.b#frag', 'localhost:4790/page?q=1', 'intranet/notes#x', 'myhost:8080', 'https://not a url']) {
    expect(searchText(link)).toBe('')
    fetchSpy = spyOn(globalThis, 'fetch')
    expect(await loadSearchGo(server, link)).toMatchObject({server, query: link, hits: [], error: ''})
    expect(fetchSpy).not.toHaveBeenCalled()
    fetchSpy.mockRestore()
    fetchSpy = undefined
  }
})

test('results read as Document, Profile or Comment with their place, whole titles, no duplicates', () => {
  expect(searchHits(entities)).toEqual([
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
  expect(asked).toEqual(['/api/Search?seed browser'])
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
    query: 'https://hyper.media/protocol',
    kind: 'link',
    hits: [],
    error: '',
  })
  expect(calls).toBe(0)
  const failed = await loadSearchGo(server, 'seed')
  expect(calls).toBe(1)
  expect(failed.hits).toEqual([])
  expect(failed.error).toBe('The server answered 503.')
})


// Every input form Search and go classifies, in one table: src/read/input-kind.ts is the one rule for the request,
// the submission path and the view (search-go.contract's sgKind mirrors it until the answer arrives): whether it is offered Open/Browse (address) and whether any of it reaches Search (searched).
const inputForms: [input: string, address: boolean, searched: boolean][] = [
  ['seed browser', false, true], // words
  ['protocol', false, true], // one word
  ['what?', false, true], // a question mark ends a word, it is not a query
  ['c#', false, true], // nor is a trailing hash
  ['hyper.media', true, true], // a bare dotted host: also searched as words
  ['hyper.media/protocol', true, false], // dotted host + path
  ['example.com?q=secret', true, false], // dotted host + query
  ['a.b#frag', true, false], // dotted host + fragment
  ['hyper.media:443', true, false], // dotted host + port
  ['localhost:4790', true, false], // single-label host + port
  ['localhost:4790/page?q=1', true, false], // single-label host + port, path, query
  ['intranet/notes#x', true, false], // single-label host + path
  ['intranet?q=1', true, false], // single-label host + query only
  ['wiki#intro', true, false], // single-label host + fragment only
  ['wiki?q=1#intro', true, false], // single-label host + query and fragment
  ['https://hyper.media/x', true, false], // a link with a scheme
  ['hm://z6Mk/doc', true, false], // a Seed link
  ['https://not a url', true, false], // a scheme with spaces is a link to Open (and refuse), never searched
  ['example.com/a b?x#y', true, false], // spaces after a dotted host: still an address, nothing of it searched
  ['intranet/a b c', true, false], // spaces after a single-label host and path
  ['what is c#?', false, true], // a question with a hash in it is words
  ['how to use a/b tests', false, true], // a slash after words is words
]

test.each(inputForms)('%p: address %p, searched %p, and no request unless searched', async (input, address, searched) => {
  expect(looksAddress(input)).toBe(address)
  // The submission path uses the same rule: words are never accepted as a web page.
  if (!address) expect(openSite(input, true).url).toBe('')
  expect(searchText(input) !== '').toBe(searched)
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({json: {entities: []}}))
  await loadSearchGo(server, input)
  expect(fetchSpy.mock.calls.length).toBe(searched ? 1 : 0)
  fetchSpy.mockRestore()
  fetchSpy = undefined
})
