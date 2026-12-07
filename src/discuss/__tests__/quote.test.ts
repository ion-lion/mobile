import {afterEach, expect, spyOn, test} from 'bun:test'
import {decode} from '../../crypto/cbor'
import {keyPairFromPrivateKey, verifyBlob} from '../../crypto/index'
import {saveKey} from '../../identity/index'
import {linkTarget} from '../../read/ids'
import {loadQuote, loadThread, postComment} from '../load'

const ACCOUNT = 'z6MkfzKMhF9k1oPaQsShWAg8xJzbWf5kaZgn1MkeZvhcAsmB'
const REF = `${ACCOUNT}/doc`
const DOC = `hm://${REF}`
const PINNED = 'bafyreigdr56o6vhyt6wveb4bdnadzbfcs7hjymr4gsgbk6dpodkn7xk5ku'
const CURRENT = 'bafyreifzfjxxmf4t5crvuvkpufpm4argcbv6wmjheun6xqojfukhbrwltq'
const EXACT = `${DOC}?v=${PINNED}`
const TEXT = 'A😊e\u0301 link Z'
const at = (fragment = 'passage[1:8]') => `${EXACT}#${fragment}`
const json = (value: unknown) => Response.json({json: value})
const paragraph = (id: string, text: string) => ({block: {id, type: 'Paragraph', text}})
const source = {
  block: {
    ...paragraph('passage', TEXT).block,
    annotations: [{type: 'Link', starts: [5], ends: [9], link: 'https://example.com'}],
  },
}
const document = (version: string, content: unknown[]) => ({
  type: 'document',
  document: {account: ACCOUNT, path: '/doc', version, content},
})
const wrapped = (link: string) => ({
  block: {id: 'embed', type: 'Embed', link, attributes: {childrenType: 'Group', view: 'Content'}},
  children: [paragraph('body', 'Comment body')],
})
const root = {
  id: 'author/root',
  author: 'author',
  targetAccount: ACCOUNT,
  targetPath: '/doc',
  createTime: 1,
  content: [wrapped(at()), paragraph('outside', 'Following block')],
}
const reply = {
  ...root,
  id: 'another/reply',
  author: 'another',
  threadRoot: root.id,
  replyParent: root.id,
  content: [paragraph('reply', 'Reply body')],
}
let fetchSpy: ReturnType<typeof spyOn>
afterEach(() => fetchSpy?.mockRestore())

function signedPost() {
  const data = new Map<string, string>()
  const store = {get: (key: string) => data.get(key) ?? null, set: (key: string, value: string) => data.set(key, value)}
  const key = keyPairFromPrivateKey(new Uint8Array(32).fill(7))
  saveKey(store, key, '', 1)
  return (server: string, url: string, parent = '', account = key.accountId) =>
    postComment(store, server, account, REF, parent, '  My comment  ', 1700000000000, url)
}

test('compose preview reads only the pinned revision and splits annotated Unicode text by code point', async () => {
  const server = 'https://quote-preview.test'
  const ids: string[] = []
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    ids.push(new URL(String(input)).searchParams.get('id')!)
    return json(document(PINNED, [{...paragraph('parent', 'parent'), children: [source]}]))
  })
  expect(await loadQuote(server, at())).toEqual({
    text: TEXT,
    before: 'A',
    selected: '😊e\u0301 lin',
    after: 'k Z',
    href: '',
    versionHref: linkTarget(at('passage'), server).replace(/^\/d\//, '/quote-reader/'),
    error: '',
    present: true,
    missing: false,
  })
  expect(ids).toEqual([EXACT])
})

test('posting emits valid signed desktop embeds for paragraph and range, and leaves empty-URL posts unquoted', async () => {
  const post = signedPost()
  const server = 'https://quote-publish.test'
  const ids: string[] = []
  const blobs: Uint8Array[] = []
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (init?.method === 'POST') {
      blobs.push(decode<{blobs: {data: Uint8Array}[]}>(init.body as Uint8Array).blobs[0]!.data)
      return json({})
    }
    const id = new URL(String(input)).searchParams.get('id')!
    ids.push(id)
    return json(document(id === EXACT ? PINNED : CURRENT, [source]))
  })
  for (const url of [at('passage'), at(), '']) expect((await post(server, url)).ok).toBe(true)
  expect(ids).toEqual([EXACT, EXACT, DOC])
  for (const [i, blob] of blobs.entries()) {
    expect(verifyBlob(blob)).toBe(true)
    const signed = decode<any>(blob)
    expect(signed.version.map(String)).toEqual([i < 2 ? PINNED : CURRENT])
    expect(signed.path).toBe('/doc')
    expect(signed.body[0]).toMatchObject(
      i < 2
        ? {
            type: 'Embed',
            link: i === 0 ? at('passage') : at(),
            view: 'Content',
            childrenType: 'Group',
            children: [{type: 'Paragraph', text: 'My comment'}],
          }
        : {type: 'Paragraph', text: 'My comment'},
    )
  }
})

test('invalid targets, unavailable exact versions, and missing identity never publish', async () => {
  const post = signedPost()
  const server = 'https://quote-refuse.test'
  let reads = 0
  let writes = 0
  let response = document(PINNED, [source, {block: {id: 'heading', type: 'Heading', text: TEXT}}])
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    if (init?.method === 'POST') writes++
    else reads++
    return json(response)
  })
  for (const [url, parent, account] of [
    [`${DOC}#passage`],
    [`${EXACT}&l#passage`],
    [at('passage+')],
    [at().replace('/doc', '/other')],
    [at(), root.id],
    [at(), '', ''],
  ])
    expect((await post(server, url!, parent, account)).ok).toBe(false)
  expect(reads).toBe(0)
  for (const fragment of ['passage[1:1]', 'passage[1:999]', 'missing', 'heading']) {
    expect((await post(server, at(fragment))).ok).toBe(false)
  }
  response = document(CURRENT, [source])
  expect((await post(server, at())).ok).toBe(false)
  response = {...document(PINNED, [source]), document: {...document(PINNED, [source]).document, path: '/other'}}
  expect((await post(server, at())).ok).toBe(false)
  expect(writes).toBe(0)
})

test('a refused publish can retry the same exact anchor without converting into an ordinary post', async () => {
  let writes = 0
  const links: string[] = []
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    if (init?.method !== 'POST') return json(document(PINNED, [source]))
    const payload = decode<{blobs: {data: Uint8Array}[]}>(init.body as Uint8Array)
    links.push(decode<any>(payload.blobs[0]!.data).body[0].link)
    return ++writes === 1 ? Response.json({error: 'Try again'}, {status: 503}) : json({})
  })
  const post = signedPost(),
    server = 'https://quote-retry.test'
  expect(await post(server, at())).toMatchObject({ok: false, error: expect.stringContaining('Try again')})
  expect(await post(server, at())).toMatchObject({ok: true, error: ''})
  expect(links).toEqual([at(), at()])
})

for (const state of ['changed', 'deleted', 'current unavailable', 'exact unavailable', 'ordinary'] as const) {
  test(`thread: ${state}`, async () => {
    const server = `https://quote-thread-${state.replaceAll(' ', '-')}.test`
    const ids: string[] = []
    const comment = state === 'ordinary' ? {...root, content: [paragraph('body', 'Comment body')]} : root
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/ListComments')) return json({comments: [comment, reply]})
      if (url.pathname.endsWith('/ResourceMetadata')) return json({metadata: {name: 'Document'}})
      const id = url.searchParams.get('id')!
      ids.push(id)
      if (id === `hm://${reply.id}`) return json({type: 'comment', comment: reply})
      if (id === EXACT) return json(state === 'exact unavailable' ? {type: 'not-found'} : document(PINNED, [source]))
      if (state === 'current unavailable') return json({type: 'not-found'})
      return json(document(CURRENT, state === 'deleted' ? [] : [paragraph('passage', 'Edited!')]))
    })
    const page = await loadThread(server, reply.id)
    expect(page.error).toBe('')
    expect(page.comments.map((c) => c.md)).toEqual([
      state === 'ordinary' ? 'Comment body' : 'Comment body\n\nFollowing block',
      'Reply body',
    ])
    expect(page.quote.present).toBe(state !== 'ordinary')
    expect(page.quote.missing).toBe(state === 'deleted')
    expect(page.quote.href).toBe(state === 'changed' ? linkTarget(`${DOC}#passage`, server).replace(/^\/d\//, "/quote-reader/") : '')
    expect(page.quote.versionHref).toBe(state === 'ordinary' ? '' : linkTarget(at('passage'), server).replace(/^\/d\//, '/quote-reader/'))
    expect(Boolean(page.quote.error)).toBe(state.endsWith('unavailable'))
    expect(page.quote.text).toBe(state === 'ordinary' || state === 'exact unavailable' ? '' : TEXT)
    expect(ids).toEqual([
      `hm://${reply.id}`,
      ...(state === 'ordinary' ? [] : state === 'exact unavailable' ? [EXACT] : [EXACT, DOC]),
    ])
  })
}
