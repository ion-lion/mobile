import {afterEach, expect, spyOn, test} from 'bun:test'
import {forget, listComments, loadDiscussions, loadThread, postComment} from '../load'
import {keyPairFromPrivateKey} from '../../crypto/index'
import {saveKey, SECRET} from '../../identity/index'
import {decode} from '../../crypto/cbor'

let fetchSpy: ReturnType<typeof spyOn>
afterEach(() => fetchSpy?.mockRestore())
const json = (value: unknown) => Response.json({json: value})
const VERSION = 'bafyreigdr56o6vhyt6wveb4bdnadzbfcs7hjymr4gsgbk6dpodkn7xk5ku'
const PARENT = 'bafyreifzfjxxmf4t5crvuvkpufpm4argcbv6wmjheun6xqojfukhbrwltq'
const SITE = 'z6MkfzKMhF9k1oPaQsShWAg8xJzbWf5kaZgn1MkeZvhcAsmB'
const root = {
  id: 'author/root',
  version: VERSION,
  author: 'author',
  targetAccount: SITE,
  targetPath: '/doc',
  content: [],
  createTime: 1,
}
const store = () => {
  const data = new Map<string, string>()
  return {
    get: (k: string) => data.get(k) ?? null,
    set: (k: string, v: string) => {
      data.set(k, v)
    },
    forget: (k: string) => {
      data.delete(k)
    },
  }
}

test('the same discussion ref and thread id retain their server on success and error', async () => {
  const west = 'https://discuss-west.test'
  const east = 'https://discuss-east.test'
  const ref = `${SITE}/doc`
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input))
    if (url.pathname === '/api/Resource') {
      return json(url.origin === west ? {type: 'comment', comment: root} : {type: 'not-found'})
    }
    if (url.pathname === '/api/ResourceMetadata') return json({metadata: {name: 'West document'}})
    return url.origin === west ? json({comments: [root]}) : new Response('', {status: 503})
  })
  const [westThread, eastThread] = await Promise.all([loadThread(west, root.id), loadThread(east, root.id)])
  expect(westThread).toMatchObject({server: west, id: root.id, docTitle: 'West document', error: ''})
  expect(eastThread).toMatchObject({server: east, id: root.id, comments: []})
  expect(eastThread.error).not.toBe('')
  const [westDiscussions, eastDiscussions] = await Promise.all([loadDiscussions(west, [ref]), loadDiscussions(east, [ref])])
  expect(westDiscussions[0]).toMatchObject({server: west, key: ref, count: 1, error: ''})
  expect(eastDiscussions[0]).toMatchObject({server: east, key: ref, count: 0, threads: []})
  expect(eastDiscussions[0]?.error).not.toBe('')
})

test('discussion refresh discards in-flight listings and late old results', async () => {
  const server = 'https://discuss-refresh.test'
  let resolve!: (r: Response) => void
  const pending = new Promise<Response>((r) => {
    resolve = r
  })
  let calls = 0
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async () =>
    ++calls === 1 ? pending : json({comments: [root]}),
  )
  const old = listComments(server, `${SITE}/doc`)
  forget(server, `${SITE}/doc`)
  const fresh = listComments(server, `${SITE}/doc`)
  const independent = calls === 2
  resolve(json({comments: []}))
  expect(independent).toBe(true)
  expect((await fresh).comments).toEqual([root])
  await old
  expect((await listComments(server, `${SITE}/doc`)).comments).toEqual([root])
})

test('thread refresh invalidates removed comments and changed document titles', async () => {
  const server = 'https://thread-refresh.test'
  let removed = false
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input))
    if (url.pathname === '/api/Resource') return json(removed ? {type: 'not-found'} : {type: 'comment', comment: root})
    if (url.pathname === '/api/ResourceMetadata') return json({metadata: {name: removed ? 'Renamed' : 'Old'}})
    return json({comments: removed ? [] : [root]})
  })
  expect((await loadThread(server, root.id)).error).toBe('')
  removed = true
  forget(server)
  expect((await loadThread(server, root.id)).error).toMatch(/unavailable/i)
})

test('posting refuses a reply parent from another document before signing or publishing', async () => {
  const s = store(),
    kp = keyPairFromPrivateKey(new Uint8Array(32).fill(7))
  saveKey(s, kp, '', 1)
  let writes = 0
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (init?.method === 'POST') {
      writes++
      return json({})
    }
    const id = new URL(String(input)).searchParams.get('id')
    return json(
      id === 'hm://author/root'
        ? {type: 'comment', comment: {...root, targetPath: '/other'}}
        : {type: 'document', document: {version: VERSION}},
    )
  })
  const reply = await postComment(
    s,
    'https://cross-doc.test',
    kp.accountId,
    `${SITE}/doc`,
    root.id,
    'hello',
    1700000000000,
  )
  expect(reply.ok).toBe(false)
  expect(reply.error).toMatch(/document/i)
  expect(writes).toBe(0)
})

test('reply to a nested parent without a root version is refused, not signed into a new thread', async () => {
  const s = store(),
    kp = keyPairFromPrivateKey(new Uint8Array(32).fill(7))
  saveKey(s, kp, '', 1)
  let writes = 0
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (init?.method === 'POST') {
      writes++
      return json({})
    }
    const id = new URL(String(input)).searchParams.get('id')
    return json(
      id === 'hm://author/child'
        ? {type: 'comment', comment: {...root, id: 'author/child', version: PARENT, threadRoot: root.id}}
        : {type: 'document', document: {version: VERSION}},
    )
  })
  const reply = await postComment(
    s,
    'https://missing-root-version.test',
    kp.accountId,
    `${SITE}/doc`,
    'author/child',
    'hello',
    1700000000000,
  )
  expect(reply.ok).toBe(false)
  expect(writes).toBe(0)
})

test('a corrupt signing key returns a safe mutation refusal rather than throwing its secret', async () => {
  const s = store()
  s.set(SECRET, JSON.stringify({account: {privateKeyB64: 'private-secret-invalid', name: '', createdAt: 1}}))
  const reply = await postComment(s, 'https://signer-error.test', 'account', `${SITE}/doc`, '', 'hello', 1)
  expect(reply.ok).toBe(false)
  expect(reply.error).not.toContain('private-secret-invalid')
})

test('posting a valid nested reply sends current document, parent and root versions', async () => {
  const s = store(),
    kp = keyPairFromPrivateKey(new Uint8Array(32).fill(7))
  saveKey(s, kp, '', 1)
  let signed: any
  let deadline: unknown
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (init?.method === 'POST') {
      deadline = (init as any).exactTimeout
      const body = decode(init.body as Uint8Array) as any
      signed = decode(body.blobs[0].data)
      return json({})
    }
    const id = new URL(String(input)).searchParams.get('id')
    return json(
      id === 'hm://author/child'
        ? {
            type: 'comment',
            comment: {...root, id: 'author/child', version: PARENT, threadRoot: root.id, threadRootVersion: VERSION},
          }
        : {type: 'document', document: {version: VERSION}},
    )
  })
  const reply = await postComment(
    s,
    'https://signed-reply.test',
    kp.accountId,
    `${SITE}/doc`,
    'author/child',
    ' hello ',
    1700000000000,
  )
  expect(reply.ok).toBe(true)
  expect(String(signed.replyParent)).toBe(PARENT)
  expect(String(signed.threadRoot)).toBe(VERSION)
  expect(String(signed.version)).toBe(VERSION)
  expect(signed.path).toBe('/doc')
  expect(deadline).toBe(15000)
})
