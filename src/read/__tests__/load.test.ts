import {afterEach, expect, spyOn, test} from 'bun:test'
import {forgetAll, loadDoc, loadDirectory, loadAuthor, siteHomeUid} from '../load'
import {sources} from '../sources'

let fetchSpy: ReturnType<typeof spyOn>
afterEach(() => fetchSpy?.mockRestore())
const json = (value: unknown) => Response.json({json: value})
const document = (name: string) => ({type: 'document', document: {metadata: {name}, content: [], authors: []}})
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return {promise, resolve}
}

test('refresh starts a new document request and late old responses cannot replace it', async () => {
  const server = 'https://read-refresh.test'
  const old = deferred<Response>()
  let reads = 0
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input))
    if (url.pathname === '/api/Resource') return ++reads === 1 ? old.promise : json(document('New'))
    return json({results: []})
  })
  const before = loadDoc(server, 'alice/page')
  forgetAll(server)
  const after = loadDoc(server, 'alice/page')
  // Release the old request even on failure; no wall-clock sleeps or stranded fetches.
  const independent = reads === 2
  old.resolve(json(document('Old')))
  expect(independent).toBe(true)
  expect((await after).title).toBe('New')
  await before
  expect((await loadDoc(server, 'alice/page')).title).toBe('New')
})

test('refresh prevents late site config and directory responses from repopulating caches', async () => {
  const server = 'https://read-meta-refresh.test'
  const oldConfig = deferred<Response>()
  const oldDirectory = deferred<Response>()
  let configs = 0,
    queries = 0
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input))
    if (url.pathname === '/hm/api/config')
      return ++configs === 1 ? oldConfig.promise : Response.json({registeredAccountUid: 'new'})
    if (url.pathname === '/api/QueryDocuments') return ++queries === 1 ? oldDirectory.promise : Response.json({})
    return json({type: 'account', metadata: {name: 'Current'}})
  })
  const configBefore = siteHomeUid(server)
  const directoryBefore = loadDirectory(server, 'alice')
  forgetAll(server)
  await siteHomeUid(server)
  await loadDirectory(server, 'alice')
  oldConfig.resolve(Response.json({registeredAccountUid: 'old'}))
  oldDirectory.resolve(Response.json({documents: [{account: 'alice', path: '/obsolete', metadata: {name: 'Obsolete'}}]}))
  await Promise.all([configBefore, directoryBefore])
  expect(await siteHomeUid(server)).toBe('new')
  expect((await loadDirectory(server, 'alice')).items.map((i) => i.title)).not.toContain('Obsolete')
})

test('refresh epochs are tracked independently for each server', async () => {
  let name = 'Old'
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
    new URL(String(input)).pathname === '/api/Resource' ? json(document(name)) : json({results: []}),
  )
  const read = sources.readDocs as any
  await read(['1:a', 'https://epoch-a.test', 'alice', 0])
  await read(['1:b', 'https://epoch-b.test', 'alice', 0])
  name = 'New'
  await read(['1:a', 'https://epoch-a.test', 'alice', 1])
  expect(await read(['1:b', 'https://epoch-b.test', 'alice', 1])).toMatchObject({
    token: '1:b', server: 'https://epoch-b.test', ref: 'alice', epoch: 1, pages: [{title: 'New'}],
  })
})

test('redirected documents use the destination for children, discussion and sharing', async () => {
  const alice = 'z6MkuBbsB1HbSNXLvJCRCrPhimY6g7tzhr4qvcYKPuSZzhno'
  const bob = 'z6MkfzKMhF9k1oPaQsShWAg8xJzbWf5kaZgn1MkeZvhcAsmB'
  const queried: any[] = []
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input))
    if (url.pathname === '/api/Resource') {
      return json(
        url.searchParams.get('id') === `hm://${alice}/old`
          ? {type: 'redirect', redirectTarget: {id: `hm://${bob}/new`, uid: bob, path: ['new']}}
          : document('Moved'),
      )
    }
    if (url.pathname === '/api/Query') queried.push(JSON.parse(url.searchParams.get('includes')!))
    return json({results: []})
  })
  const page = await loadDoc('https://redirect.test', `${alice}/old`)
  expect(page.ref).toBe(`${alice}/old`) // stack lookup remains keyed by the requested location
  expect([page.uid, page.path, page.shareUrl]).toEqual([bob, 'new', `https://redirect.test/hm/${bob}/new`])
  expect(queried).toEqual([[{space: bob, path: '/new', mode: 'Children'}]])
})

test('redirect cycles terminate with an actionable document error', async () => {
  const alice = 'z6MkuBbsB1HbSNXLvJCRCrPhimY6g7tzhr4qvcYKPuSZzhno'
  let calls = 0
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    if (++calls > 5) throw new Error('test guard: unbounded redirect')
    const id = new URL(String(input)).searchParams.get('id')
    return json({type: 'redirect', redirectTarget: id === `hm://${alice}/a` ? `hm://${alice}/b` : `hm://${alice}/a`})
  })
  const page = await loadDoc('https://redirect-cycle.test', `${alice}/a`)
  expect(page.error).toMatch(/redirect/i)
  expect(calls).toBe(2)
})

test('a failed child listing is a retryable error rather than a cached empty document', async () => {
  let fail = true
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    if (new URL(String(input)).pathname === '/api/Resource') return json(document('Page'))
    return fail ? new Response('', {status: 503}) : json({results: []})
  })
  expect((await loadDoc('https://children-failure.test', 'alice')).error).toMatch(/503/)
  fail = false
  expect((await loadDoc('https://children-failure.test', 'alice')).error).toBe('')
})

test('a failed author listing can recover on retry without a forced epoch change', async () => {
  let fail = true
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    if (new URL(String(input)).pathname === '/api/Account') return json({type: 'account', metadata: {name: 'Alice'}})
    return fail ? new Response('', {status: 503}) : json({results: []})
  })
  expect((await loadAuthor('https://author-failure.test', 'alice')).error).toMatch(/503/)
  fail = false
  expect((await loadAuthor('https://author-failure.test', 'alice')).error).toBe('')
})

test('a reader request cannot adopt another visit or server’s settled page', async () => {
  const a = 'https://visit-a.test'
  const b = 'https://visit-b.test'
  const ref = 'alice/page'
  const late = deferred<Response>()
  const requests: string[] = []
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input))
    if (url.pathname !== '/api/Resource') return json({results: []})
    requests.push(url.origin)
    if (requests.length === 1) return late.promise
    return json(document(`Page ${requests.length}`))
  })
  const read = sources.readDocs as any
  const old = read(['visit-1', a, ref, 0])
  expect(await read(['visit-1', a, '', 0])).toMatchObject({pages: []}) // covered does nothing
  const renewed = await read(['visit-2', a, ref, 0])
  late.resolve(json(document('Old visit')))
  expect(await old).toMatchObject({token: 'visit-1', pages: [{title: 'Old visit'}]})
  expect(renewed).toMatchObject({token: 'visit-2', pages: [{title: 'Page 2'}]})
  expect(await read(['visit-2', a, ref, 0])).toEqual(renewed)
  expect(await read(['visit-2', b, ref, 0])).toMatchObject({server: b, pages: [{title: 'Page 3'}]})
  expect(requests).toEqual([a, a, b])
})

// A directory title or path can suggest the wrong kind. Only the returned Resource identifies the publication.
for (const [type, kind] of [
  ['hm://hyper.media/app', 'App'],
  ['hm://hyper.media/agent', 'Agent'],
  ['hm://other.example/app', ''],
  [undefined, ''],
] as const) {
  test(`reader identifies ${type ?? 'untyped document'} from its metadata on the opened site`, async () => {
    const server = 'https://reader.example:8443'
    forgetAll('https://default.example')
    const origins = new Set<string>()
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input))
      origins.add(url.origin)
      if (url.pathname === '/api/Resource') {
        return json({type: 'document', document: {
          metadata: {name: 'Agent', type},
          content: [{block: {id: 'body', type: 'Paragraph', text: 'Publication body'}}],
          authors: ['alice'],
        }})
      }
      if (url.pathname === '/api/Account') return json({metadata: {name: 'Alice'}})
      return json({results: []})
    })
    const address = `${server}/hm/z6MkpjsgA1Dy1iAAgJ3wdthseA2iWdiryFW3FKAY4JemirkW/agent%20app`
    const page = await loadDoc('https://default.example', address)
    expect(page.error).toBe('')
    expect(page.publicationKind).toBe(kind)
    expect(page.shareUrl).toBe(address)
    expect([page.uid, page.path]).toEqual(['z6MkpjsgA1Dy1iAAgJ3wdthseA2iWdiryFW3FKAY4JemirkW', 'agent app'])
    expect(page.blocks[0]?.md).toBe('Publication body')
    expect(page.authors[0]?.href).toBe('/a/alice')
    expect([...origins]).toEqual([server])
  })
}

// Ion's review of #13 at c18b8c8: citation counts are optional, so the body never waits for the InteractionSummary.
test('a document is readable while its interaction summary is still pending', async () => {
  const server = 'https://read-summary-pending.test'
  const summary = deferred<Response>()
  const asked: string[] = []
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input))
    asked.push(url.pathname)
    if (url.pathname === '/api/InteractionSummary') return summary.promise
    if (url.pathname === '/api/Resource')
      return json({
        type: 'document',
        document: {metadata: {name: 'Readable'}, content: [{block: {id: 'p1', type: 'Paragraph', text: 'Body text'}}], authors: []},
      })
    return json({results: []})
  })
  try {
    const page = await loadDoc(server, 'z6MkfzKMhF9k1oPaQsShWAg8xJzbWf5kaZgn1MkeZvhcAsmB/readable')
    expect(page.error).toBe('')
    expect(page.blocks.map((b) => b.md)).toContain('Body text')
    // The document load does not ask for the summary at all: the shared readInteractions answer does.
    expect(asked).not.toContain('/api/InteractionSummary')
    const interactions = sources.readInteractions!(
      [server, 'z6MkfzKMhF9k1oPaQsShWAg8xJzbWf5kaZgn1MkeZvhcAsmB/readable', 0] as any,
      {} as any,
      {} as any,
      {} as any,
    ) as Promise<any>
    let settled = false
    interactions.then(() => (settled = true))
    await Promise.resolve()
    expect(settled).toBe(false)
    summary.resolve(json({citations: 1, comments: 0, blocks: {p1: {citations: 1}}}))
    expect(await interactions).toMatchObject({citations: 1, blocks: [{id: 'p1', cites: 1}]})
  } finally {
    summary.resolve(json({}))
  }
})

test('reader retries the same unexpected load without replaying a write or leaking the exception', async () => {
  const args = ['reader-recovery', 'https://reader-recovery.test', 'alice/page', 0]
  const read = sources.readDocs as any
  const methods: string[] = []
  let reads = 0
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    methods.push(init?.method ?? 'GET')
    if (new URL(String(input)).pathname !== '/api/Resource') return json({results: []})
    if (++reads > 2) return json(document('Recovered'))
    // Simulate a fault in reader processing after a successful transport and envelope decode.
    const broken = document('Broken')
    Object.defineProperty(broken.document, 'content', {get() { throw new Error('private fixture text') }})
    const response = json(null)
    response.json = async () => ({json: broken})
    return response
  })
  for (let i = 0; i < 2; i++) {
    await expect(read(args)).rejects.toMatchObject({
      reason: 'READER_UNEXPECTED', message: 'Unexpected reader load failure',
    })
  }
  expect(await read(args)).toMatchObject({
    token: args[0], server: args[1], ref: args[2], epoch: 0, pages: [{title: 'Recovered'}],
  })
  expect(reads).toBe(3)
  expect(methods.every((m) => m === 'GET')).toBe(true)
})

test('reader keeps expected transport, HTTP and document validation errors in the normal page answer', async () => {
  const read = sources.readDocs as any
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const {hostname} = new URL(String(input))
    if (hostname === 'offline-reader.test') throw new Error('offline fixture')
    if (hostname === 'http-reader.test') return new Response('', {status: 404})
    return json({type: 'not-found'})
  })
  for (const [host, expected] of [['offline', "Couldn't reach the server."], ['http', 'The server answered 404.'], ['invalid', 'document']]) {
    const reply = await read([host, `https://${host}-reader.test`, 'alice/page', 0])
    expect(reply.pages[0].error).toContain(expected)
  }
})
