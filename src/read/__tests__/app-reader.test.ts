import {afterEach, expect, spyOn, test} from 'bun:test'
import {appSectionKeys} from '../address'
import {forget, loadDoc} from '../load'
import {readAppRuntime} from '../sources'

const server = 'https://signed.test'
const uid = 'z6MkuBbsB1HbSNXLvJCRCrPhimY6g7tzhr4qvcYKPuSZzhno'
const signer = 'z6MkfzKMhF9k1oPaQsShWAg8xJzbWf5kaZgn1MkeZvhcAsmB'
const version = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
const ref = `${uid}/app`
const appId = `hm://${ref}`
const type = (kind: string) => `hm://hyper.media/${kind}`
const child = (slug: string, kind: string) => ({
  id: {uid, path: ['app', slug]},
  metadata: {name: slug, type: type(kind)},
})
const children = [
  child('a', 'page'),
  child('b', 'page'),
  child('unlisted', 'page'),
  child('go', 'tool'),
  child('wake', 'trigger'),
  {...child('secret', 'tool'), visibility: 2},
  {...child('foreign', 'page'), id: {uid: signer, path: ['app', 'foreign']}},
  {...child('nested', 'page'), id: {uid, path: ['app', 'b', 'nested']}},
  child('other', 'document'),
]
const embed = (id: string) => ({block: {type: 'Embed', id, link: `${appId}/${id}`}})
const document = {
  account: uid,
  path: '/app',
  version,
  authors: [signer],
  updateTime: '2026-12-02T12:00:00Z',
  metadata: {type: type('app'), name: 'Signed title', summary: 'Signed summary', homePage: `${appId}/b`},
  content: ['b', 'go', 'wake', 'a', 'a', 'secret'].map(embed),
}
const ok = (json: unknown) => Response.json({json})
let mock: ReturnType<typeof spyOn>
function fixture(
  doc: unknown = document,
  query: () => unknown = () => ({results: children}),
  other?: (url: URL) => Response,
) {
  const requests: URL[] = []
  mock = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input))
    requests.push(url)
    if (url.pathname === '/api/Resource') return ok({type: 'document', document: doc})
    if (url.pathname === '/api/Query') return ok(query())
    if (url.pathname === '/api/Account') return ok({metadata: {name: 'Signer'}})
    if (url.pathname === '/hm/api/config') return Response.json({registeredAccountUid: uid})
    if (other) return other(url)
    throw new Error(`Unexpected ${url.pathname}`)
  })
  return requests
}
afterEach(() => {
  mock?.mockRestore()
  forget(server)
})

test('all five routes use the signed parent and preserve the exact gateway, revision and query', async () => {
  const req = fixture()
  const root = `https://READ.example:443/hm/${uid}/%61pp`
  const tail = `?q=%2b&q=+&%76=${version}`
  const address = `${root}/%3Aapp/%70ages${tail}`
  const pages = await loadDoc(server, address)
  expect(pages).toMatchObject({
    title: 'Signed title',
    summary: 'Signed summary',
    uid,
    path: 'app',
    appId,
    version,
    appSection: 'pages',
    appPages: true,
    shareUrl: address,
    bookmarkUrl: `hm://${uid}/%61pp/%3Aapp/%70ages${tail}`,
    appHomePage: `${appId}/b`,
    appToolCount: 1,
    appPageCount: 2,
    appTriggerCount: 1,
    appChildrenError: '',
    blocks: [],
  })
  expect(pages.authors.map((a) => [a.uid, a.name])).toEqual([[signer, 'Signer']])
  expect(pages.children.map((c) => c.title)).toEqual(['b', 'a'])
  expect(pages.unlistedPages.map((c) => c.title)).toEqual(['unlisted'])
  expect(pages.appSections.map((s) => s.key)).toEqual([...appSectionKeys])
  for (const {key, url, href} of pages.appSections) {
    expect(url).toBe(key === 'pages' ? address : root + (key === 'home' ? '' : `/:app/${key}`) + tail)
    const next = await loadDoc(server, decodeURIComponent(href.slice(3)))
    expect(next).toMatchObject({appSection: key, shareUrl: url, version, appId, error: ''})
    if (key === 'tools' || key === 'triggers')
      expect(next.children.map((c) => c.title)).toEqual([key === 'tools' ? 'go' : 'wake'])
  }
  const saved = await loadDoc(server, `bookmark:${pages.bookmarkUrl}`)
  expect(saved).toMatchObject({appSection: 'pages', version, shareUrl: pages.bookmarkUrl, appId})
  expect(
    req
      .filter((r) => r.pathname === '/api/Resource')
      .every((r) => r.searchParams.get('id') === `${appId}?v=${version}`),
  ).toBe(true)
})

test('hm sections preserve reader context and latest-with-citation; bare registered sites keep their route shape', async () => {
  const requests = fixture()
  const tail = `?v=${version}&l&x=%2B#chapter`
  const page = await loadDoc(server, `@read:https://other.test|${appId}/:app/settings${tail}`)
  const tools = page.appSections.find((s) => s.key === 'tools')!
  expect(decodeURIComponent(tools.href.slice(3))).toBe(`@read:https://other.test|${appId}/:app/tools${tail}`)
  expect(page.shareUrl.endsWith(tail)).toBe(true)
  expect(requests[0]!.searchParams.get('id')).toBe(appId)
  const bare = await loadDoc(server, '@site:read.example/%61pp/:app/tools?tag=+')
  expect(bare.bookmarkUrl).toBe(`hm://${uid}/%61pp/:app/tools?tag=+`)
  expect(decodeURIComponent(bare.appSections[0]!.href.slice(3))).toBe('@site:read.example/%61pp?tag=+')
})

test('failed/incomplete children stay unknown with a usable shell, then Retry can confirm empty', async () => {
  let response: unknown = null
  const req = fixture({...document, content: []}, () => response)
  const url = `${appId}/:app/tools`
  const first = await loadDoc(server, url)
  expect(first).toMatchObject({
    error: '',
    title: 'Signed title',
    appToolCount: -1,
    appPageCount: -1,
    appTriggerCount: -1,
    appChildrenError: expect.stringContaining("Couldn't"),
    shareUrl: url,
  })
  expect(first.appSections).toHaveLength(5)
  response = {results: []}
  expect(await loadDoc(server, url)).toMatchObject({
    error: '',
    children: [],
    appChildrenError: '',
    appToolCount: 0,
    appPageCount: 0,
    appTriggerCount: 0,
  })
  expect(req.filter((r) => r.pathname === '/api/Query')).toHaveLength(2)
})

test('a declared child absent from the index is not evidence that the app lists zero children', async () => {
  fixture(document, () => ({results: []}))
  expect(await loadDoc(server, appId)).toMatchObject({
    appPageCount: -1,
    error: '',
    appChildrenError: expect.any(String),
  })
})

test('unknown section, wrong document type and wrong pin do not silently become app Home', async () => {
  const req = fixture({...document, metadata: {type: type('agent')}})
  expect((await loadDoc(server, `${appId}/:app/other`)).error).not.toBe('')
  expect(req).toHaveLength(0)
  const url = `${appId}/:app/settings`
  expect(await loadDoc(server, url)).toMatchObject({
    shareUrl: url,
    appSection: '',
    error: expect.stringContaining('not point to an app'),
  })
  expect((await loadDoc(server, appId)).appSection).toBe('')
  const pin = `${url}?v=bafyreidvpdmrexn2bhhuyys2ha4qtmfmvk75dqyw3r2mzvevnealg44vre`
  expect(await loadDoc(server, pin)).toMatchObject({
    shareUrl: pin,
    appSection: '',
    error: expect.stringContaining('version'),
  })
})

test('config model exposes only confirmed names from signed schema refs, never values', async () => {
  const metadata = {
    ...document.metadata,
    publicConfigSchema: `ipfs://${version}`,
    privateConfigSchema: version,
    publicConfig: {ONLY_MISSING: '', SET: false, COUNT: 0, VALUE: 'secret-value', UNUSED: 'not-for-display'},
    privateConfig: {FAKE: 'never-display'},
  }
  fixture({...document, metadata}, undefined, () =>
    ok({
      value: {
        type: type('struct'),
        properties: Object.fromEntries(['ONLY_MISSING', 'SET', 'COUNT', 'VALUE'].map((key) => [key, {required: true}])),
      },
    }),
  )
  const page = await loadDoc(server, ref)
  expect(page).toMatchObject({
    appSection: 'home',
    appMissingPublicNames: ['ONLY_MISSING'],
    appRequiredPrivateNames: ['ONLY_MISSING', 'SET', 'COUNT', 'VALUE'],
  })
  for (const text of ['secret-value', 'not-for-display', 'never-display'])
    expect(JSON.stringify(page)).not.toContain(text)
})

test('runtime fallback checks signed home + registered config independently; offline is not stopped', async () => {
  let reachable = true
  mock = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input))
    if (url.pathname === '/api/Resource')
      return ok({type: 'document', document: {account: uid, path: '', metadata: {siteUrl: 'https://site.example'}}})
    if (url.pathname === '/hm/api/config')
      return Response.json({registeredAccountUid: uid, appEnvironmentUrl: 'https://runtime.example'})
    if (reachable) return Response.json({apps: [{appId, privateConfigKeys: []}]})
    throw new Error('offline')
  })
  expect(await readAppRuntime([ref, '', [], ['TOKEN'], 0, server])).toEqual({
    status: 'Running',
    server: 'runtime.example',
    missingNames: ['TOKEN'],
  })
  reachable = false
  expect(await readAppRuntime([ref, '', [], ['TOKEN'], 1, server])).toEqual({
    status: 'Not reachable',
    server: 'runtime.example',
    missingNames: [],
  })
})

test('only confirmed unconfigured space bindings are stopped, not failed registration or lookup', async () => {
  const responses = [
    ok({type: 'document', document: {account: uid, path: '', metadata: {}}}),
    ok({type: 'not-found'}),
    ok({type: 'document', document: {account: uid, path: '', metadata: {siteUrl: 'https://site.example'}}}),
    Response.json({registeredAccountUid: signer}),
  ]
  mock = spyOn(globalThis, 'fetch').mockImplementation(async () => responses.shift()!)
  for (const status of ['Not running', 'Not reachable', 'Not reachable']) {
    expect(await readAppRuntime([ref, '', ['REGION'], ['TOKEN'], 0, server])).toEqual({
      status, server: '', missingNames: ['REGION'],
    })
  }
  expect(responses).toHaveLength(0)
})
