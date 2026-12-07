import {afterEach, expect, spyOn, test} from 'bun:test'
import {commentPostStore, forget, listComments, loadThread, postComment} from '../load'
import {commentRecordIdFromBlob, keyPairFromPrivateKey} from '../../crypto/index'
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

const PICK = 'app:/tmp/picked/12-1.png'
const picked = (bytes: Uint8Array) => ({
  fs: {
    stat: async () => ({isFile: true, size: bytes.length}),
    readFile: async () => bytes,
  },
})
const png = new Uint8Array(
  Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2L8AAAAASUVORK5CYII=', 'base64'),
)

test('a photo-only comment uploads the bytes and standard Image block in the signed batch', async () => {
  const s = store()
  const kp = keyPairFromPrivateKey(new Uint8Array(32).fill(7))
  saveKey(s, kp, '', 1)
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (init?.method !== 'POST') return json({type: 'document', document: {version: VERSION}})
    expect(new URL(String(url)).pathname).toBe('/api/PublishBlobs')
    const {blobs} = decode<{blobs: {data: Uint8Array; cid?: string}[]}>(init.body as Uint8Array)
    expect(blobs).toHaveLength(2)
    expect(blobs[1]!.data).toEqual(png)
    expect(blobs[1]!.cid).toStartWith('bafkrei')
    expect(decode<any>(blobs[0]!.data).body).toEqual([
      {id: 'c2', type: 'Image', text: '', link: `ipfs://${blobs[1]!.cid}`, annotations: [], children: []},
    ])
    return json({})
  })
  const reply = await postComment(
    commentPostStore(s, picked(png)),
    'https://photo-only.test',
    kp.accountId,
    `${SITE}/doc`,
    '',
    '  ',
    1700000000000,
    {photo: PICK, mentions: []},
  )
  expect(reply.ok).toBe(true)
})

test('a chunked photo uses the desktop importer root and publishes every leaf with the reply', async () => {
  const s = store()
  const kp = keyPairFromPrivateKey(new Uint8Array(32).fill(7))
  saveKey(s, kp, '', 1)
  const bytes = Uint8Array.from({length: 262144 + 3}, (_, i) => i % 251)
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10])
  // Golden generated by Seed desktop's client fileToIpfsBlobs using the same bytes.
  const expected = 'bafybeiafixd2kpfqe4s3ujrbhteytr37nkbqpuicjdgcai7fuz3gagcsae'
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (init?.method !== 'POST') {
      return json(
        new URL(String(url)).searchParams.get('id') === 'hm://author/root'
          ? {type: 'comment', comment: root}
          : {type: 'document', document: {version: VERSION}},
      )
    }
    const {blobs} = decode<{blobs: {data: Uint8Array; cid?: string}[]}>(init.body as Uint8Array)
    expect(blobs.slice(1).map((b) => [b.cid, b.data.length])).toEqual([
      ['bafkreicklrhdqy3xttyrkopjhyrp4eajfo5o4vdezstdkkant7sjlsvt2y', 262144],
      ['bafkreiglqn42yieyvilfakpdsoffdwqlz3h4ach5m6k7iaixqzd7s3c3gq', 3],
      [expected, 104],
    ])
    const comment = decode<any>(blobs[0]!.data)
    expect(String(comment.replyParent)).toBe(VERSION)
    expect(comment.body[0].text).toBe('👋\uFFFC')
    expect(comment.body[0].annotations).toEqual([
      {type: 'Embed', link: `hm://${SITE}/:profile`, starts: [1], ends: [2], attributes: {mentionKind: 'account'}},
    ])
    expect(comment.body[1].link).toBe(`ipfs://${expected}`)
    expect(JSON.stringify(comment)).not.toContain('local nickname')
    return json({})
  })
  const reply = await postComment(
    commentPostStore(s, picked(bytes)),
    'https://chunked-photo.test',
    kp.accountId,
    `${SITE}/doc`,
    root.id,
    '👋\uE000',
    1700000000000,
    {
      photo: PICK,
      mentions: [{token: '\uE000', label: 'local nickname', kind: 'account', href: `hm://${SITE}/:profile`}],
    },
  )
  expect(reply.ok).toBe(true)
})

test('wrong file type, oversized and out-of-picker paths are refused before publish', async () => {
  const s = store()
  const kp = keyPairFromPrivateKey(new Uint8Array(32).fill(7))
  saveKey(s, kp, '', 1)
  let reads = 0
  const storage = {
    fs: {
      stat: async (path: string) => ({isFile: true, size: path === PICK ? 20 : 2_000_001}),
      readFile: async () => {
        reads++
        return new Uint8Array(20)
      },
    },
  }
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async () => {
    throw new Error('unexpected fetch')
  })
  const send = (photo: string) =>
    postComment(
      commentPostStore(s, storage),
      'https://bad-photo.test',
      kp.accountId,
      `${SITE}/doc`,
      '',
      'Do not send just the text',
      1700000000000,
      {photo, mentions: []},
    )
  expect((await send(PICK)).error).toMatch(/JPEG/)
  expect((await send('app:/tmp/picked/12-2.jpg')).error).toMatch(/2 MB/)
  expect((await send('app:/tmp/picked/../private')).error).toMatch(/picker/)
  expect(reads).toBe(1)
  expect(fetchSpy).not.toHaveBeenCalled()
})

test('an identical retry finds the known comment or resends exactly the same signed bytes', async () => {
  for (const indexed of [true, false]) {
    const s = store()
    const kp = keyPairFromPrivateKey(new Uint8Array(32).fill(7))
    saveKey(s, kp, '', 1)
    let id = ''
    const writes: Uint8Array[] = []
    const server = `https://retry-${indexed}.test`
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (init?.method === 'POST') {
        const payload = init.body as Uint8Array
        writes.push(payload)
        const {blobs} = decode<{blobs: {data: Uint8Array}[]}>(payload)
        id = await commentRecordIdFromBlob(blobs[0]!.data)
        if (writes.length === 1) throw new Error('connection lost')
        return json({})
      }
      if (id && new URL(String(url)).searchParams.get('id') === `hm://${id}`) {
        return json(indexed ? {type: 'comment', comment: {id}} : {type: 'not-found'})
      }
      return json({type: 'document', document: {version: VERSION}})
    })
    const send = (t: number) =>
      postComment(commentPostStore(s, picked(png)), server, kp.accountId, `${SITE}/doc`, '', 'hello', t, {
        photo: PICK,
        mentions: [],
      })
    expect((await send(1700000000000)).error).toMatch(/did not confirm/)
    const originalId = id
    const retry = await send(1700000030000)
    expect(retry).toEqual({ok: true, error: '', value: `/c/${originalId}`})
    expect(writes).toHaveLength(indexed ? 1 : 2)
    if (!indexed) expect(writes[1]).toEqual(writes[0]!)
    expect((await send(1700000060000)).value).not.toBe(retry.value)
    fetchSpy.mockRestore()
  }
})

test('thread readback includes a just-published photo reply before the listing catches up', async () => {
  const reply = {
    ...root,
    id: 'author/reply',
    threadRoot: root.id,
    replyParent: root.id,
    content: [{block: {id: 'c2', type: 'Image', link: `ipfs://${VERSION}`}}],
  }
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input))
    if (url.pathname === '/api/Resource') return json({type: 'comment', comment: reply})
    if (url.pathname === '/api/ResourceMetadata') return json({metadata: {name: 'Thread document'}})
    return json({comments: [root]})
  })
  const page = await loadThread('https://lagging-thread.test', reply.id)
  expect(page.comments.map((c) => c.id)).toEqual([root.id, reply.id])
  expect(page.comments[1]?.photos[0]?.src).toBe(`https://lagging-thread.test/hm/api/image/${VERSION}?size=L`)
})
