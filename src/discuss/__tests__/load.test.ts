import {afterEach, expect, spyOn, test} from 'bun:test'
import {changeComment, editableCommentText, forget, listCommentVersions, loadCommentHistory, listComments, loadThread, postComment} from '../load'
import {commentRecordIdFromBlob, createComment, keyPairFromPrivateKey, signerFromKeyPair} from '../../crypto/index'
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


test('comment edits re-read the version, use the original key and preserve reply references', async () => {
  const seed = new Uint8Array(32).fill(5)
  const author = keyPairFromPrivateKey(seed).accountId
  const docId = {uid: SITE, path: ['doc']}
  const timestamp = 1_750_000_000_000
  const content = [{block: {type: 'Paragraph' as const, id: 'c1', text: 'Before'}}]
  const original = await createComment({content, docId, docVersion: VERSION, timestampMs: timestamp}, signerFromKeyPair(seed))
  const id = await commentRecordIdFromBlob(original.blobs[0]!.data)
  const server = 'https://revise-mobile.test'
  const c = {...root, id, author, targetVersion: VERSION, content, createTime: timestamp,
    replyParent: 'parent/id', replyParentVersion: PARENT, threadRoot: 'parent/id', threadRootVersion: PARENT}
  const keys = store()
  let posted: any[] = []
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input, options) => {
    const url = new URL(String(input))
    if (url.pathname === '/api/Resource') {
      expect(url.searchParams.get('id')).toBe(`hm://${id}`)
      return json({type: 'comment', comment: c})
    }
    expect(url.pathname).toBe('/api/PublishBlobs')
    const body = decode(options!.body as Uint8Array) as {blobs: {data: Uint8Array}[]}
    posted.push(decode(body.blobs[0]!.data))
    return json({})
  })
  const edit = {kind: 'edit' as const, text: 'After'}
  expect((await changeComment(keys, server, id, PARENT, edit, timestamp + 10)).error).toContain('comment changed')
  expect((await changeComment(keys, server, id, VERSION, edit, timestamp + 10)).error).toContain('key is not on this device')
  expect(posted).toHaveLength(0)
  saveKey(keys, keyPairFromPrivateKey(seed), "Author", timestamp)
  expect((await changeComment(keys, server, id, VERSION, edit, timestamp + 10)).ok).toBe(true)
  expect(posted[0].id).toBe(id.split('/')[1]!)
  expect(posted[0].body[0].text).toBe('After')
  expect(String(posted[0].replyParent)).toBe(PARENT)
  expect(String(posted[0].threadRoot)).toBe(PARENT)
  expect((await changeComment(keys, server, id, VERSION, {kind: 'delete'}, timestamp + 20)).ok).toBe(true)
  expect(posted[1].id).toBe(posted[0].id)
  expect(posted[1].body).toEqual([])
})

test('editing never flattens children, links, annotations or multiple blocks', () => {
  const block = {type: 'Paragraph', id: 'c1', text: 'Text'}
  expect(editableCommentText({...root, content: [{block}]})).toBe('Text')
  for (const content of [
    [{block}, {block}], [{block, children: [{block}]}],
    [{block: {...block, link: 'https://example.org'}}], [{block: {...block, annotations: [{type: 'Link'}]}}],
  ]) expect(editableCommentText({...root, content})).toBeNull()
})

test('history reads by stable comment ID without a key and exposes failures for retry', async () => {
  const server = 'https://mobile-history.test'
  const version = {...root, content: [{block: {type: 'Paragraph', id: 'c1', text: 'Earlier version'}}], updateTime: 3}
  let fail = true
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input))
    expect(url.pathname).toBe('/api/ListCommentVersions')
    expect([...url.searchParams]).toEqual([['id', root.id]])
    return fail ? new Response('', {status: 503}) : json({versions: [version]})
  })
  expect((await loadCommentHistory(server, root.id)).error).toBe('Could not load edit history')
  fail = false
  expect(await listCommentVersions(server, root.id)).toEqual([version])
  expect(await loadCommentHistory(server, root.id)).toEqual({id: root.id, error: '', versions: [{id: VERSION, md: 'Earlier version', at: 3}]})
})
