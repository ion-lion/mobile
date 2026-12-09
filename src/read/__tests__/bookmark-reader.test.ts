import {expect, spyOn, test} from 'bun:test'
import type {Args, Storage, Store} from '../../../app.contract.d.ts'
import {bookmarkSources} from '../bookmark-reader'
import {loadDoc} from '../load'

const server = 'https://bookmark-fixture.test'
const uid = 'z6MkfzKMhF9k1oPaQsShWAg8xJzbWf5kaZgn1MkeZvhcAsmB'
const home = `hm://${uid}`
const url = `${home}/page`

function fixture(initial?: unknown[]) {
  let file: Uint8Array | undefined = initial && new TextEncoder().encode(JSON.stringify(initial))
  let failNextWrite = false
  const storage = {
    fs: {
      async readFile() {
        if (!file) throw Object.assign(new Error(), {code: 'ENOENT'})
        return file
      },
      async atomicWriteFile(_path: string, bytes: Uint8Array) {
        if (failNextWrite) {
          failNextWrite = false
          throw new Error('Device write failed')
        }
        file = bytes
      },
    },
  } as unknown as Storage
  const store = {} as Store
  return {
    write: (...args: Args<'readBookmarkWrite'>) => bookmarkSources.readBookmarkWrite!(args, store, storage),
    shelf: (owner: string) => bookmarkSources.readBookmarkShelf!([owner], store, storage),
    counts: (...args: Args<'readBookmarkCounts'>) => bookmarkSources.readBookmarkCounts!(args, store, storage),
    marks: (...args: Args<'readBookmarkMarks'>) => bookmarkSources.readBookmarkMarks!(args, store, storage),
    failNextWrite: () => {
      failNextWrite = true
    },
    dump: () => JSON.parse(new TextDecoder().decode(file)),
  }
}

test('same URL is independent for two identities and No identity; examples are not saved records', async () => {
  const f = fixture()
  for (const owner of ['', 'alice', 'bob'])
    await f.write(server, owner, 'toggle', url, owner || 'anonymous', 'v1', 1, 100, '', '', '')
  await f.write(server, 'alice', 'remove', home, '', '', 0, 0, '', '', '')
  expect((await f.shelf('alice')).items.map((b) => b.url)).not.toContain(home)
  expect((await f.shelf('bob')).items.find((b) => b.url === home)?.example).toBe(true)
  expect(f.dump()[0].items).toEqual([{url, title: 'anonymous'}])
  await f.write(server, 'alice', 'forget-owner', '', '', '', 0, 0, '', '', '')
  expect((await f.shelf('alice')).saved).toEqual([])
  expect((await f.shelf('bob')).saved).toEqual([url])
  expect((await f.shelf('')).seen).toHaveLength(1)
})

test('literal and encoded bookmarks coexist on disk and reopen with their own Share address', async () => {
  const f = fixture()
  const urls = [`${home}/café`, `${home}/caf%C3%A9`]
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const req = new URL(String(input))
    if (req.pathname !== '/api/Resource') return Response.json({json: {results: []}})
    expect(req.searchParams.get('id')).toBe(`${home}/caf%C3%A9`)
    return Response.json({json: {type: 'document', document: {version: 'v1', metadata: {name: 'Café'}, authors: [], content: []}}})
  })
  try {
    for (const url of urls) {
      const page = await loadDoc(server, url)
      expect(page).toMatchObject({error: '', title: 'Café', shareUrl: url})
      await f.write(server, '', 'toggle', page.bookmarkUrl, page.title, page.version, 0, 100, '', '', '')
    }
    const expected = [...urls].reverse()
    expect(f.dump()[0].items).toEqual(expected.map((url) => ({url, title: 'Café'})))
    const rows = (await f.shelf('')).items.filter((item) => !item.example)
    expect(rows.map((row) => row.url)).toEqual(expected)
    for (const row of rows) {
      expect(await loadDoc(server, `bookmark:${row.url}`)).toMatchObject({error: '', title: 'Café', shareUrl: row.url})
    }
  } finally {
    fetch.mockRestore()
  }
})

test('file retains selectors and all comment fields, checks only doc refs, and uses existing exact native detail routes', async () => {
  const author = 'zDnaeoRRKjNBZyRhCA7K4k9f3PLNHgDH1yRtLJuW1LHeXWeMZ'
  const f = fixture(),
    exact = `${url}?v=fixed#block[1:4]`,
    id = `${author}/z6ABmJwg73c4Ty`
  for (const address of [exact, `${home}/:profile`, `${home}/:sessions`, 'https://example.org/a?q=1#b']) {
    await f.write(server, '', 'toggle', address, address, 'v1', 3, 100, '', '', '')
  }
  await f.write(server, '', 'toggle', `hm://${id}`, 'Comment', '', 0, 0, id, url, author)
  expect(f.dump()[0].items[0]).toEqual({
    url: `hm://${id}`,
    title: 'Comment',
    commentId: id,
    targetUrl: url,
    authorAccountId: author,
  })
  const shelf = await f.shelf('')
  expect(shelf.eligible.map((b) => b.url)).toEqual([exact])
  expect(shelf.details.map((b) => b.href.split('?')[0])).toEqual([`/c/${id}`, `/a/${uid}`])
  expect(shelf.saved).toContain(exact)
})

// Discussion and directory bookmarks open native screens that never acknowledge a count, so a count would never clear.
test('bookmarks that open a native discussion or directory screen are not checked for changes', async () => {
  const f = fixture()
  for (const address of [`${url}/:comments`, `${home}/:directory`, url]) {
    await f.write(server, '', 'toggle', address, address, 'v1', 0, 100, '', '', '')
  }
  const shelf = await f.shelf('')
  expect(shelf.details.map((b) => b.url).sort()).toEqual([`${home}/:directory`, `${url}/:comments`])
  expect(shelf.eligible.map((b) => b.url)).toEqual([url])
})

test('check is scoped; one new comment clears after successful acknowledgement without rewriting the record', async () => {
  const f = fixture()
  await f.write(server, 'a', 'toggle', url, 'First title', 'v1', 0, 1000, '', '', '')
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json({
      json: {
        type: 'document',
        id: {uid, path: ['page']},
        version: 'v1',
        activitySummary: {commentCount: 1, latestChangeTime: {seconds: '1'}},
      },
    }),
  )
  try {
    const count = async (epoch: number) => {
      const shelf = await f.shelf('a')
      return f.counts(server, 'a', shelf.eligible, shelf.seen, epoch, shelf.items)
    }
    const fresh = await count(2)
    expect(fresh).toMatchObject({owner: 'a', server, epoch: 2})
    expect(fresh.items[0]).toMatchObject({count: 1, countLabel: '1 new comment', changedAt: 1000})
    await f.write(server, 'a', 'ack', url, 'Changed title', 'v1', 1, 1000, '', '', '')
    expect((await count(3)).items[0]).toMatchObject({count: 0, title: 'First title', changedAt: 0})
    fetch.mockRejectedValue(new Error('offline'))
    expect((await count(4)).items[0]?.count).toBe(0)
  } finally {
    fetch.mockRestore()
  }
})

test('unsupported exact targets fail locally; a moved supported doc is not followed, even on retry', async () => {
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json({json: {type: 'redirect', redirectTarget: home}}),
  )
  try {
    for (const address of [`${url}/:activity`, `${url}/a%2Fb`]) {
      const result = await loadDoc(server, `bookmark:${address}`)
      expect(result).toMatchObject({ref: `bookmark:${address}`, uid: '', blocks: [], bookmarkUrl: ''})
      expect(result.error).not.toBe('')
      expect(result.shareUrl === address || result.shareUrl === '').toBe(true)
    }
    expect(fetch).not.toHaveBeenCalled()
    for (let i = 0; i < 2; i++) expect((await loadDoc(server, `bookmark:${url}`)).error).toContain('redirects')
    expect(fetch.mock.calls.map(([r]) => new URL(String(r)).searchParams.get('id'))).toEqual([url, url])
  } finally {
    fetch.mockRestore()
  }
})

test('a saved fixed block reads the exact revision and returns only the requested block', async () => {
  const version = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
  const input = `${url}?v=${version}#wanted`
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json({
      json: {
        type: 'document',
        document: {
          account: uid,
          path: '/page',
          version,
          content: [
            {block: {type: 'Paragraph', id: 'other', text: 'Not the bookmark'}},
            {block: {type: 'Paragraph', id: 'wanted', text: 'The saved block'}},
          ],
        },
      },
    }),
  )
  try {
    const page = await loadDoc(server, `bookmark:${input}`)
    expect(page).toMatchObject({error: '', version, bookmarkUrl: input, shareUrl: input})
    expect(page.blocks.map((b) => b.id)).toEqual(['wanted'])
    expect(fetch.mock.calls.map(([r]) => new URL(String(r)).searchParams.get('id'))).toEqual([`${url}?v=${version}`])
  } finally {
    fetch.mockRestore()
  }
})

test('acknowledging a fixed block checkpoints the latest summary without changing the saved address', async () => {
  const f = fixture()
  const old = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
  const address = `${url}?v=${old}#wanted`
  let head = 'head-1',
    comments = 2,
    seconds = '2'
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json({
      json: {
        type: 'document',
        id: {uid, path: ['page']},
        version: head,
        activitySummary: {commentCount: comments, latestChangeTime: {seconds}},
      },
    }),
  )
  try {
    await f.write(server, 'alice', 'toggle', address, 'Archived', old, 1, 1000, '', '', '')
    expect((await f.shelf('alice')).seen).toEqual([{url: address, version: 'head-1', comments: 2, changeTime: 2000}])
    const count = async (epoch: number) => {
      const shelf = await f.shelf('alice')
      return (await f.counts(server, 'alice', shelf.eligible, shelf.seen, epoch, shelf.items)).items[0]!
    }
    head = 'head-2'
    comments = 4
    seconds = '3'
    expect(await count(1)).toMatchObject({count: 3, countLabel: '2 new comments, new version', changedAt: 3000})
    const checked = async (epoch: number) => {
      const shelf = await f.shelf('alice')
      return (await f.counts(server, 'alice', shelf.eligible, shelf.seen, epoch, shelf.items)).checked
    }
    expect(await checked(10)).toBe(1)
    await f.write(server, 'alice', 'ack', address, 'New title must not replace this', old, 1, 1000, '', '', '')
    expect(await count(2)).toMatchObject({url: address, title: 'Archived', count: 0})
    fetch.mockRejectedValue(new Error('offline'))
    // Every check failed: nothing was checked, so Start must not say "Nothing new since you looked".
    expect(await checked(11)).toBe(0)
    await f.write(server, 'alice', 'ack', address, 'Archived', old, 1, 1000, '', '', '')
    expect((await f.shelf('alice')).seen).toEqual([{url: address, version: 'head-2', comments: 4, changeTime: 3000}])
    expect((await f.shelf('')).seen).toEqual([])
    // Every document lookup asks for the latest page, never the fixed address. The site's own name and icon
    // (its home document's metadata, or its account) are the only other requests.
    const documentCalls = fetch.mock.calls.filter(([r]) => !/\/(ResourceMetadata|Account)\b/.test(new URL(String(r)).pathname))
    for (const [request] of documentCalls) expect(new URL(String(request)).searchParams.get('id')).toBe(url)
  } finally {
    fetch.mockRestore()
  }
})


test('a saved range shows only the selected code points with clipped marks at its fixed revision', async () => {
  const version = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
  const input = `${url}?v=${version}#wanted%5B1%3A4%5D`
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json({json: {type: 'document', document: {account: uid, path: '/page', version, content: [
      {block: {type: 'Paragraph', id: 'other', text: 'Sibling'}, children: [
        {block: {type: 'Paragraph', id: 'wanted', text: 'A😀BéZ', annotations: [
          {type: 'Bold', starts: [0], ends: [3]},
        ]}, children: [{block: {type: 'Paragraph', id: 'child', text: 'Child'}}]},
      ]},
    ]}}}),
  )
  try {
    const page = await loadDoc(server, `bookmark:${input}`)
    expect(page).toMatchObject({error: '', version, bookmarkUrl: input, shareUrl: input, children: []})
    expect(page.blocks.map(({id, md}) => ({id, md}))).toEqual([{id: 'wanted', md: '**😀B**é'}])
    expect(fetch.mock.calls.map(([r]) => new URL(String(r)).searchParams.get('id'))).toEqual([`${url}?v=${version}`])
    for (const fragment of ['wanted[4:6]', 'wanted[2:2]', 'missing[0:1]']) {
      const missing = `${url}?v=${version}#${fragment}`
      const result = await loadDoc(server, `bookmark:${missing}`)
      expect(result).toMatchObject({blocks: [], bookmarkUrl: '', shareUrl: missing})
      expect(result.error).toContain(fragment.startsWith('missing') ? 'requested block' : 'requested text range')
    }
  } finally {
    fetch.mockRestore()
  }
})


test('a committed web address with a gateway-like path stays HTTPS on save, reload and remove', async () => {
  const f = fixture()
  const committed = `https://example.com/hm/${uid}?keep=a%2Fb#saved`
  await f.write(server, '', 'toggle', committed, 'Web', '', 0, 0, '', '', '')
  const shelf = await f.shelf('')
  expect(shelf.saved).toEqual([committed])
  expect(shelf.items[0]).toMatchObject({url: committed, kind: 'Web'})
  expect(shelf.eligible).toEqual([])
  await f.write(server, '', 'remove', committed, '', '', 0, 0, '', '', '')
  expect((await f.shelf('')).saved).toEqual([])
})

test('retry after a failed atomic write saves exactly one bookmark', async () => {
  const f = fixture()
  const save = () => f.write(server, '', 'toggle', url, 'Page', 'v1', 0, 100, '', '', '')
  f.failNextWrite()
  await expect(save()).rejects.toThrow('Device write failed')
  expect((await f.shelf('')).saved).toEqual([])
  await save()
  expect((await f.shelf('')).saved).toEqual([url])
})

test('a partial check reports fewer checked bookmarks than eligible ones, so Start does not claim nothing changed', async () => {
  const f = fixture()
  const other = `${home}/other`
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const id = new URL(String(input)).searchParams.get('id')
    if (id === other) throw new Error('offline')
    return Response.json({
      json: {type: 'document', id: {uid, path: ['page']}, version: 'head-1', activitySummary: {commentCount: 1, latestChangeTime: {seconds: '1'}}},
    })
  })
  try {
    await f.write(server, 'alice', 'toggle', url, 'Page', '', 0, 0, '', '', '')
    await f.write(server, 'alice', 'toggle', other, 'Other', '', 0, 0, '', '', '')
    const shelf = await f.shelf('alice')
    expect(shelf.eligible).toHaveLength(2)
    const counts = await f.counts(server, 'alice', shelf.eligible, shelf.seen, 1, shelf.items)
    // One of two answered: not a complete comparison (app.contract requires checked == eligible.length).
    expect(counts.checked).toBe(1)
  } finally {
    fetch.mockRestore()
  }
})

test('a Seed bookmark shows its site name and icon once its mark is looked up, and its short id before', async () => {
  const f = fixture()
  const site = 'https://site-mark-fixture.test'
  const shelf = await f.shelf('')
  expect(shelf.items[0]).toMatchObject({origin: 'z6Mkfz…AsmB', site: '', icon: '', siteId: uid})
  expect(shelf.sites).toEqual([uid])
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
    String(input).includes('ResourceMetadata')
      ? Response.json({json: {metadata: {name: 'Hypermedia', icon: 'ipfs://bafyicon'}}})
      : Response.json({json: {type: 'not-found'}}),
  )
  try {
    const marks = await f.marks(site, shelf.sites)
    expect(marks).toMatchObject({server: site, uids: [uid], marks: [{uid, name: 'Hypermedia'}]})
    expect(marks.marks[0]!.icon).toContain('bafyicon')
  } finally {
    fetch.mockRestore()
  }
})

test('a finished count shows while a site mark lookup is still pending, and concurrent shelves share one lookup', async () => {
  const f = fixture()
  const site = 'https://slow-mark-fixture.test'
  await f.write(site, 'a', 'toggle', url, 'Latest', 'v1', 0, 1000, '', '', '')
  let marksAsked = 0
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    if (/ResourceMetadata|\/Account/.test(String(input))) {
      marksAsked++
      return new Promise<Response>(() => {})
    }
    return Response.json({
      json: {
        type: 'document',
        id: {uid, path: ['page']},
        version: 'v2',
        activitySummary: {commentCount: 1, latestChangeTime: {seconds: '2'}},
      },
    })
  })
  try {
    const shelf = await f.shelf('a')
    let marked = false
    const first = f.marks(site, shelf.sites).then(() => (marked = true))
    const second = f.marks(site, shelf.sites).then(() => (marked = true))
    const counted = await f.counts(site, 'a', shelf.eligible, shelf.seen, 1, shelf.items)
    expect(counted.items[0]).toMatchObject({url, count: 2, origin: 'z6Mkfz…AsmB'})
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(marked).toBe(false)
    expect(marksAsked).toBe(1)
    void first
    void second
  } finally {
    fetch.mockRestore()
  }
})

test('the detail scope follows the parsed address, web links are never scoped, and saving keeps the address', async () => {
  const f = fixture()
  const server2 = 'https://scope-fixture.test'
  const offline = spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'))
  const addresses = {
    [`${url}?v=bafyreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy`]: 'version',
    [`${url}?v=bafyreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy&l`]: '',
    [`${url}#blk1`]: 'block',
    [`${url}#blk1[2:5]`]: 'block',
    [url]: '',
    'https://example.com/page?v=2#section': '',
  }
  try {
    for (const address of Object.keys(addresses)) await f.write(server2, 'b', 'toggle', address, 'T', '', 0, 0, '', '', '')
    const shelf = await f.shelf('b')
    for (const [address, scope] of Object.entries(addresses)) {
      const item = shelf.items.find((i) => i.url === address)
      expect(item?.scope).toBe(scope)
    }
    expect(shelf.items.find((i) => i.url.startsWith('https:'))).toMatchObject({kind: 'Web', origin: 'example.com', siteId: ''})
    expect(new Set(shelf.saved)).toEqual(new Set(Object.keys(addresses)))
  } finally {
    offline.mockRestore()
  }
})

test('a bookmark saved offline has no baseline, so a later successful check is not a comparison', async () => {
  const f = fixture()
  const offline = spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'))
  try {
    await f.write(server, 'alice', 'toggle', url, 'Page', '', -1, 0, '', '', '')
  } finally {
    offline.mockRestore()
  }
  const shelf = await f.shelf('alice')
  expect(shelf.eligible).toHaveLength(1)
  expect(shelf.seen).toEqual([])
  const online = spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json({
      json: {type: 'document', id: {uid, path: ['page']}, version: 'head-1', activitySummary: {commentCount: 0, latestChangeTime: {seconds: '1'}}},
    }),
  )
  try {
    const counts = await f.counts(server, 'alice', shelf.eligible, shelf.seen, 1, shelf.items)
    // The check succeeded, but nothing was compared: Start must not say "Nothing new since you looked".
    expect(counts.checked).toBe(0)
    expect(counts.items[0]!.count ?? 0).toBe(0)
  } finally {
    online.mockRestore()
  }
})

for (const scheme of ['', 'https://']) {
  for (const [label, prefix] of [['marker', `%68m/${uid}`], ['account', `hm/%7A${uid.slice(1)}`]]) {
    test(`save and reopen a ${scheme || 'bare'} gateway with an encoded ${label}`, async () => {
      const f = fixture()
      const version = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
      const suffix = `/caf%C3%A9?v=${version}&tag=a%2fb&tag=a%2Fb&tag=a'b#part[0:2]`
      const host = `${scheme ? 'https' : 'bare'}-${label}.bookmark-fixture.test`
      const server = `https://${host}`
      const raw = `${scheme}${host}/${prefix}${suffix}`
      const saved = `${home}${suffix}`
      const pinnedId = `${home}/caf%C3%A9?v=${version}`
      const reads: string[] = []
      const fetch = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const request = new URL(String(input))
        expect(request.origin).toBe(server)
        if (request.pathname !== '/api/Resource') return Response.json({json: {results: []}})
        const id = request.searchParams.get('id')!
        reads.push(id)
        if (id !== pinnedId) return Response.json({json: {type: 'not-found'}})
        return Response.json({json: {type: 'document', document: {
          version, metadata: {name: 'Pinned passage'}, authors: [],
          content: [{block: {id: 'part', type: 'Paragraph', text: 'Body'}}],
        }}})
      })
      try {
        const page = await loadDoc(server, scheme ? raw : `@site:${raw}`)
        expect(page).toMatchObject({error: '', version, shareUrl: raw})
        expect(reads).toEqual([pinnedId])
        await f.write(server, '', 'toggle', page.bookmarkUrl, page.title, version, 0, 0, '', '', '')
        const shelf = await f.shelf('')
        expect(shelf.saved).toEqual([saved])
        expect(shelf.contexts).toEqual([{url: saved, server}])
        reads.length = 0 // Adding a pinned bookmark also checks latest for its badge, not for rendering.
        const entry = shelf.contexts[0]!
        const reopened = await loadDoc(entry.server, `bookmark:${entry.url}`)
        expect(reopened).toMatchObject({error: '', version, shareUrl: saved})
        expect(reopened.blocks.map(({id, md}) => [id, md])).toEqual([['part', 'Bo']])
        expect(reads).toEqual([pinnedId])
      } finally {
        fetch.mockRestore()
      }
    })
  }
}

test('only a scoped live home gets an identity key; projection does not rewrite shelf records', async () => {
  const pinned = `${home}?v=bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su`
  const urls = [home, pinned, `${home}/:profile`, `${home}#block`, url, `${server}/hm/${uid}`]
  const stored = [{owner: 'alice', items: urls.map(url => ({url, title: 'Stored'})),
    contexts: urls.map(url => ({url, server})), seen: [], hidden: []}]
  const f = fixture(stored)
  const shelf = await f.shelf('alice')
  expect(shelf.items.filter(b => b.identityKey)).toMatchObject([{url: home, title: 'Stored', identityKey: `${server}/hm/${uid}`}])
  expect(f.dump()).toEqual(stored)
  expect(shelf.saved).toEqual(urls)
  expect((await f.shelf('bob')).items.every(b => !b.identityKey)).toBe(true)
})
