import {afterEach, expect, spyOn, test} from 'bun:test'
import {loadDoc, loadDocs} from '../load'
import {sources} from '../sources'

const uid = 'z6MkuBbsB1HbSNXLvJCRCrPhimY6g7tzhr4qvcYKPuSZzhno'
const root = `hm://${uid}`
const version = 'bafyreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const current = 'https://published.example'
const api = (json: unknown) => Response.json({json})
const rootInfo = (siteUrl: string, fields = {}) => ({
  type: 'document', id: {uid, path: []}, metadata: {siteUrl}, ...fields,
})

let fetchSpy: ReturnType<typeof spyOn>
afterEach(() => fetchSpy?.mockRestore())

function fixture(siteUrl: string, info: () => Response | Promise<Response> = () => api(rootInfo(siteUrl))) {
  const lookups: string[] = []
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input))
    const id = url.searchParams.get('id') ?? ''
    if (url.pathname === '/api/DocumentInfo') {
      lookups.push(`${url.origin}|${id}`)
      return info()
    }
    if (url.pathname === '/hm/api/config') return Response.json({registeredAccountUid: uid})
    if (url.pathname === '/api/Resource') {
      return api({type: 'document', document: {
        metadata: {name: 'Page', siteUrl: id === root ? siteUrl : 'https://not-the-root.example'}, version,
        content: [{block: {id: 'body', type: 'Paragraph', text: 'Text'}}],
      }})
    }
    return api({results: []})
  })
  return lookups
}

test('ordinary sharing uses the latest root address and encodes each segment; scope and bookmark stay intact', async () => {
  const server = 'https://share-encoded.test'
  const lookups = fixture(`${current}/`)
  const path = 'paper notes/é 100%#?'
  const encoded = 'paper%20notes/%C3%A9%20100%25%23%3F'
  const scoped = `@read:${server}|${root}/${encoded}`
  const [plain, linked] = await loadDocs(server, [`${uid}/${path}`, scoped])
  for (const page of [plain!, linked!]) {
    expect(page).toMatchObject({server, path, uid, error: '', bookmarkUrl: `${root}/${encoded}`, shareUrl: `${current}/${encoded}`})
  }
  expect(linked!.ref).toBe(scoped)
  expect(await loadDoc(server, `${uid}/third`)).toMatchObject({shareUrl: `${current}/third`})
  expect(lookups).toEqual([`${server}|${root}`])
})

test('opening the latest root supplies its own publication metadata without an extra request', async () => {
  const server = 'https://share-root.test'
  const lookups = fixture(current)
  expect(await loadDoc(server, root)).toMatchObject({shareUrl: current, bookmarkUrl: root})
  expect(await loadDoc(server, `${root}/child`)).toMatchObject({shareUrl: `${current}/child`})
  expect(lookups).toEqual([])
})

test('saved, pinned, cited, queried, focused and explicit web addresses do not use publication lookup', async () => {
  const server = 'https://share-exact.test'
  const lookups = fixture(current)
  const plain = `${root}/page`
  const cases = [
    [`bookmark:${plain}`, plain],
    ...[`${plain}?v=${version}`, `${plain}?v=${version}&l`, `${plain}?x=1`, `${plain}#body`,
      `${server}/hm/${uid}/page`, `${server}/page`, 'https://another-site.test/page',
    ].map((address) => [address, address]),
  ]
  for (const [ref, shareUrl] of cases) {
    expect(await loadDoc(server, ref!)).toMatchObject({error: '', shareUrl})
  }
  expect(lookups).toEqual([])
})

test('bad, missing or unrelated root metadata and reserved hosted routes keep the legacy share URL', async () => {
  const cases = [
    () => api(rootInfo('http://unsecured.example')),
    () => api(rootInfo('https://user@credentials.example')),
    () => api(rootInfo('https://path.example/path/..')),
    () => api(rootInfo('https://query.example?')),
    () => api(rootInfo('https://fragment.example#')),
    () => api(rootInfo(current, {id: {uid: 'another-account', path: []}})),
    () => api(rootInfo(current, {id: {uid, path: ['child']}})),
    () => api(rootInfo(current, {redirectInfo: {republish: true}})),
    () => new Response('', {status: 503}),
  ]
  for (const [i, reply] of cases.entries()) {
    fetchSpy?.mockRestore()
    const server = `https://share-invalid-${i}.test`
    const ref = `${uid}/child`
    fixture(current, reply)
    expect(await loadDoc(server, ref)).toMatchObject({error: '', shareUrl: `${server}/hm/${ref}`})
  }
  fetchSpy?.mockRestore()
  fixture(current)
  const server = 'https://share-reserved.test'
  expect(await loadDoc(server, `${uid}/hm/child`)).toMatchObject({error: '', shareUrl: `${server}/hm/${uid}/hm/child`})
})

test('read epoch invalidates cached addresses after publish, change and removal on that origin only', async () => {
  const server = 'https://share-refresh.test'
  const other = 'https://share-other.test'
  let siteUrl = ''
  const lookups = fixture('', () => api(rootInfo(siteUrl)))
  const read = sources.readDocs!
  const ref = `${root}/nested/page`
  for (const [epoch, expectedOrigin] of ['', current, 'https://moved.example', ''].entries()) {
    siteUrl = expectedOrigin
    const [page] = await read([server, [ref], epoch], null as never)
    expect(page?.shareUrl).toBe(expectedOrigin ? `${expectedOrigin}/nested/page` : ref)
    if (epoch === 1) expect((await loadDoc(other, ref)).shareUrl).toBe(`${current}/nested/page`)
  }
  expect((await loadDoc(other, ref)).shareUrl).toBe(`${current}/nested/page`)
  expect(lookups.filter((key) => key === `${server}|${root}`)).toHaveLength(4)
  expect(lookups.filter((key) => key === `${other}|${root}`)).toHaveLength(1)
})

test('a late root lookup from before refresh cannot restore the old shared domain', async () => {
  const server = 'https://share-race.test'
  let started!: () => void
  const lookedUp = new Promise<void>((resolve) => { started = resolve })
  let complete!: (response: Response) => void
  const old = new Promise<Response>((resolve) => { complete = resolve })
  let count = 0
  fixture('', () => {
    if (++count > 1) return api(rootInfo(current))
    started()
    return old
  })
  const read = sources.readDocs!
  const ref = `${root}/first`
  const before = read([server, [ref], 0], null as never)
  await lookedUp
  const after = read([server, [ref], 1], null as never)
  complete(api(rootInfo('https://old.example')))
  expect((await before)[0]?.shareUrl).toBe(ref)
  expect((await after)[0]?.shareUrl).toBe(`${current}/first`)
  expect((await loadDoc(server, `${root}/second`)).shareUrl).toBe(`${current}/second`)
  expect(count).toBe(2)
})
