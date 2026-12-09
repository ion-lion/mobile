import {afterEach, expect, spyOn, test} from 'bun:test'
import {loadSearchGo, looksAddress, searchHits, searchText} from '../search-go'
import {openSite} from '../open-site'
import {inputKind} from '../input-kind'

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

test('typed words never follow a gateway redirect or use credentials', async () => {
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.redirect('https://other.test/api/Search?query=private+words', 307),
  )
  const answer = await loadSearchGo(server, 'private words')
  expect(answer.hits).toEqual([])
  expect(answer.error).not.toBe('')
  expect(fetchSpy).toHaveBeenCalledTimes(1)
  expect(fetchSpy).toHaveBeenCalledWith(
    `${server}/api/Search?query=private+words`,
    expect.objectContaining({credentials: 'omit', redirect: 'error'}),
  )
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
  ['intranet/', true, false], // a single-label host and a bare path
  ['bücher/katalog?q=1', true, false], // an internationalized single-label host with a path and query
  ['bücher#teil', true, false], // an internationalized single-label host with a fragment
  ['bücher', false, true], // one word, even a non-ASCII one, is words
  // Address-like drafts Browse cannot parse: never searched, and not offered Open (the sheet says so).
  ['localhost:99999/x', false, false],
  ['exa%mple.com/x?q=1', false, false],
  ['[::1/path', false, false],
  // Ion's review at a888095: network-path references and a host with a stray space before its path or query.
  ['//host/path?q=1', false, false], // Browse cannot open a network-path reference: malformed, never searched
  ['//hyper.media/doc#blk', false, false],
  ['example.com /path?q=1', false, false],
  ['example.com ?q=1', false, false],
  ['intranet /notes#x', false, false],
  ['hyper.media is great', false, false], // a dotted first token is a host: an address that cannot be opened
  ['localhost:4790 /x', false, false],
  // Ion's review at bab5daf: a single-label host whose query or fragment starts with a space. Browse opens it (as the
  // earlier head did), and none of it is searched.
  ['intranet? q=1', true, false],
  ['intranet?\tq=secret&x=1', false, false], // Browse refuses a tab: malformed, and still never searched
  ['wiki# intro', true, false],
  ['bücher?  q=1#teil', true, false],
  ['localhost:4790? q=1', true, false],
  // A lone trailing qualifier is still part of a word.
  ['why?', false, true],
  ['why? ', false, true],
  // Ordinary multi-word text still searches, including a sentence ending in a dot or a word with a colon at its end.
  ['mr. smith', false, true],
  ['note: buy milk', false, true],
  ['how to use a/b tests', false, true],
  ['how to use a/b tests', false, true], // a slash after words is words
]

test.each(inputForms)('%p: address %p, searched %p, and no request unless searched', async (input, address, searched) => {
  expect(looksAddress(input)).toBe(address)
  // The submission path uses the same rule: words are never accepted as a web page, and every schemeless address is
  // (Browse keeps working for it).
  if (!address) expect(openSite(input, true).url).toBe('')
  else if (!input.includes('://') && !input.toLowerCase().startsWith('hm:')) expect(openSite(input, true).error).toBe('')
  expect(searchText(input) !== '').toBe(searched)
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({json: {entities: []}}))
  await loadSearchGo(server, input)
  expect(fetchSpy.mock.calls.length).toBe(searched ? 1 : 0)
  fetchSpy.mockRestore()
  fetchSpy = undefined
})

// Ion's review of #13 at a1a5705: no regression against main's Browse validator. main's openWebAddress, as it was:
function mainOpenWebAddress(input: string) {
  const invalid = {url: '', error: 'Enter an HTTP or HTTPS web address without credentials.'}
  const value = input.trim()
  if (/^hm:/i.test(value)) return {url: '', error: 'Use Open for an hm:// document link.'}
  if (/[\x00-\x1f\x7f\\]/.test(value)) return invalid
  const hasScheme = /^[a-z][a-z\d+.-]*:/i.test(value)
  const hostPort = /^(?:localhost|[\w.-]+\.[\w-]+):\d+(?:[/?#]|$)/i.test(value)
  const address = hasScheme && !hostPort ? value : `https://${value}`
  const authority = /^https?:\/\/([^/?#]+)/i.exec(address)?.[1]
  if (!authority || authority.includes('@')) return invalid
  try {
    const url = new URL(address)
    if (!url.hostname || url.username || url.password) return invalid
    return {url: url.href, error: ''}
  } catch {
    return invalid
  }
}

// Every schemeless form main's Browse accepted keeps Browse (and Open) and never reaches Search, except the two
// intentional ones: one plain word ("protocol", "bücher"), and a word ending in a bare "?" or "#" ("what?", "c#"),
// which are text to search.
const schemelessForms = [
  'intranet/', 'intranet/notes', 'intranet/a b c', 'intranet?q=1', 'intranet#top', 'intranet/x?y#z',
  'bücher/', 'bücher/katalog', 'bücher/katalog?q=1', 'bücher#teil', 'bücher?q=1', 'café/menu du jour',
  'hyper.media', 'hyper.media/', 'hyper.media/a b?x#y', 'example.com?q=secret', 'a.b#frag', 'xn--bcher-kva.example/x',
  'localhost:4790', 'localhost:4790/', 'localhost:4790/page?q=1', 'example.com:8080/x', 'bücher.example/katalog',
  'bücher。example/katalog?q=1', 'bücher．example#teil', 'bücher｡example/x', // internationalized dots
  'cafe\u0301/menu', 'cafe\u0301.example/menu?q=1', 'cafe\u0301#carte', // a decomposed accent (NFD)
  'intranet? q=1', 'wiki# intro', 'bücher?  q=1#teil',
  'protocol', 'bücher', 'what?', 'c#', 'intranet?', 'intranet#',
]
const intentionalWords = new Set(['protocol', 'bücher', 'what?', 'c#', 'intranet?', 'intranet#'])

test.each(schemelessForms)('%p: Browse as on main, never searched unless it is plain text', async (input) => {
  const onMain = mainOpenWebAddress(input).error === ''
  expect(onMain).toBe(true) // every row here was accepted by main's Browse
  const words = intentionalWords.has(input)
  expect(looksAddress(input)).toBe(!words || input.includes('.'))
  if (!words) expect(openSite(input, true).url).toBe(mainOpenWebAddress(input).url)
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({json: {entities: []}}))
  await loadSearchGo(server, input)
  expect(fetchSpy.mock.calls.length).toBe(words || inputKind(input) === 'host' ? 1 : 0)
  fetchSpy.mockRestore()
  fetchSpy = undefined
})


test('search by a current contact name finds the same profile and does not show a foreign alias', async () => {
  const target = `hm://${site}`
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input))
    expect(url.searchParams.has('perspectiveAccountUid')).toBe(false)
    return Response.json({json: {entities: [
      {type: 'contact', id: {id: target}, title: 'Foreign Friend'},
      {type: 'profile', id: {id: target}, title: 'Ion'},
    ]}})
  })
  const label = {uid: site, name: 'My Friend'}
  expect((await loadSearchGo(server, 'My Friend', [label])).hits).toEqual([
    {kind: 'Person', url: target, title: 'My Friend', detail: 'Profile'},
  ])
  expect((await loadSearchGo(server, 'Foreign Friend')).hits).toEqual([
    {kind: 'Person', url: target, title: 'Ion', detail: 'Profile'},
  ])
})
