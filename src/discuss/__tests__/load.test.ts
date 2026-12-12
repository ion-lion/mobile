import {afterEach, expect, spyOn, test} from 'bun:test'
import {changeComment, editableCommentText, loadCommentForEdit, loadCommentHistory, listCommentVersions, forget, listComments, loadDiscussions, loadThread, postComment} from '../load'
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

  // A deleted leaf no longer has a child to point to it. Keep it through a
  // refresh on the publishing server, even if a lagging listing repeats its body.
  const parent = {...root, id: 'parent/id', author: 'parent'}
  let list = [parent, c]
  fetchSpy.mockImplementation(async (input) => {
    const url = new URL(String(input))
    if (url.pathname === '/api/ResourceMetadata') return json({metadata: {name: 'Doc'}})
    if (url.pathname === '/api/ListComments') return json({comments: list})
    throw new Error(`Unexpected ${url.pathname}`)
  })
  expect((await listComments(server, `${SITE}/doc`)).comments.find((r) => r.id === id)).toMatchObject({deleted: true, content: []})
  list = [parent]
  forget(server)
  const page = await loadThread(server, id)
  expect(page.comments.map((r) => [r.id, r.deleted, r.depth])).toEqual([[parent.id, false, 0], [id, true, 1]])
  expect(JSON.stringify(page)).not.toContain('Before')
  expect((await listComments('https://other-peer.test', `${SITE}/doc`)).comments).toEqual([parent])
})

const textBlocks = (text: string) => [{block: {id: 'c1', type: 'Paragraph', text}}]

for (const type of ['tombstone', 'not-found']) {
  test(`${type}: rebuild omitted root and parent from versions without exposing archived bodies`, async () => {
    const server = `https://deleted-${type}.test`
    const parent = {...root, id: 'author/nested', replyParent: root.id, threadRoot: root.id}
    const child = {...parent, id: 'author/live', replyParent: parent.id, content: textBlocks('Surviving child')}
    let archives = 0
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input))
      const id = url.searchParams.get('id') ?? ''
      switch (url.pathname) {
        case '/api/ListComments': return json({comments: [child]})
        case '/api/ResourceMetadata': return json({metadata: {name: 'Document title'}})
        case '/api/Resource': return json({type, id: {id}})
        case '/api/ListCommentVersions':
          archives++
          return json({versions: [{...(id === root.id ? root : parent), content: textBlocks('Archived excerpt')}]})
        default: throw new Error(url.pathname)
      }
    })
    const [discussion] = await loadDiscussions(server, [`${SITE}/doc`])
    expect(discussion).toMatchObject({count: 3, threads: [{id: root.id, deleted: true, replies: 2, md: 'Comment deleted'}]})
    const thread = await loadThread(server, parent.id)
    expect(thread).toMatchObject({id: parent.id, docTitle: 'Document title', ref: `${SITE}/doc`, error: ''})
    expect(thread.comments.map((r) => [r.id, r.depth, r.md])).toEqual([
      [root.id, 0, 'Comment deleted'], [parent.id, 1, 'Comment deleted'], [child.id, 2, 'Surviving child'],
    ])
    expect(thread.comments[1]?.href).toBe('/c/author/nested')
    expect(JSON.stringify(await listComments(server, `${SITE}/doc`))).not.toContain('Archived excerpt')
    expect(await loadCommentHistory(server, parent.id)).toEqual({id: parent.id, error: 'Comment deleted', versions: []})
    expect(archives).toBe(2)
  })
}


test('do not release history if the current Resource becomes deleted during the archive read', async () => {
  const server = 'https://history-race.test'
  let deleted = false
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    if (new URL(String(input)).pathname === '/api/Resource') return json(deleted ? {type: 'tombstone'} : {type: 'comment', comment: root})
    deleted = true
    return json({versions: [{...root, content: textBlocks('Removed')}]})
  })
  expect(await loadCommentHistory(server, root.id)).toEqual({id: root.id, error: 'Comment deleted', versions: []})
})

test('edit loader reads fresh, refuses unsupported bodies and never returns archived text', async () => {
  const server = 'https://edit-loader.test'
  let record: unknown = {type: 'comment', comment: {...root, version: 'new', content: textBlocks('Fresh')}}
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    if (new URL(String(input)).pathname === '/api/ListComments') return json({comments: [{...root, content: textBlocks('Stale')}]})
    return json(record)
  })
  await listComments(server, `${SITE}/doc`)
  expect(await loadCommentForEdit(server, root.id)).toEqual({id: root.id, version: 'new', text: 'Fresh', error: ''})
  record = {type: 'comment', comment: {...root, content: [...textBlocks('do not flatten'), ...textBlocks('two blocks')]}}
  expect(await loadCommentForEdit(server, root.id)).toMatchObject({text: '', version: '', error: expect.stringMatching(/safely/)})
  record = {type: 'tombstone'}
  expect(await loadCommentForEdit(server, root.id)).toEqual({id: root.id, version: '', text: '', error: 'Comment deleted'})
  expect((await listComments(server, `${SITE}/doc`)).comments[0]).toMatchObject({deleted: true, content: []})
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
    if (url.pathname === '/api/Resource') {
      expect(url.searchParams.get('id')).toBe(`hm://${root.id}`)
      return json({type: 'comment', comment: version})
    }
    expect(url.pathname).toBe('/api/ListCommentVersions')
    expect([...url.searchParams]).toEqual([['id', root.id]])
    return fail ? new Response('', {status: 503}) : json({versions: [version]})
  })
  expect((await loadCommentHistory(server, root.id)).error).toBe('Could not load edit history')
  fail = false
  expect(await listCommentVersions(server, root.id)).toEqual([version])
  expect(await loadCommentHistory(server, root.id)).toEqual({id: root.id, error: '', versions: [{id: VERSION, md: 'Earlier version', at: 3}]})
})

test('a cold direct link to a deleted leaf shows its placeholder, not its archive', async () => {
  const server = 'https://cold-deleted-leaf.test'
  const leaf = {...root, id: 'author/leaf', replyParent: root.id, threadRoot: root.id, content: textBlocks('Archived leaf')}
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async input => {
    const url = new URL(String(input))
    switch (url.pathname) {
      case '/api/Resource': return json({type: 'not-found'})
      case '/api/ListCommentVersions':
        expect(url.searchParams.get('id')).toBe(leaf.id)
        return json({versions: [leaf]})
      case '/api/ListComments': return json({comments: [root]})
      case '/api/ResourceMetadata': return json({metadata: {name: 'Document'}})
      default: throw new Error(url.pathname)
    }
  })
  const page = await loadThread(server, leaf.id)
  expect(page).toMatchObject({id: leaf.id, error: '', offline: false})
  expect(page.comments.map(c => [c.id, c.depth, c.deleted])).toEqual([[root.id, 0, false], [leaf.id, 1, true]])
  expect(JSON.stringify(page)).not.toContain('Archived leaf')
})

test('editing a surviving nested reply does not resolve the deleted ancestors again', async () => {
  const server = 'https://revise-nested-survivor.test'
  const keys = store()
  const owner = keyPairFromPrivateKey(new Uint8Array(32).fill(41))
  const at = 1_750_000_000_000
  saveKey(keys, owner, 'Original author', at)
  const content = textBlocks('Surviving reply')
  const {blobs} = await createComment({content, docId: {uid: SITE, path: ['doc']}, docVersion: VERSION, timestampMs: at}, signerFromKeyPair(owner))
  const id = await commentRecordIdFromBlob(blobs[0]!.data)
  const live = {...root, id, author: owner.accountId, content, targetVersion: VERSION,
    replyParent: 'author/deleted-parent', replyParentVersion: PARENT, threadRoot: root.id, threadRootVersion: VERSION}
  const calls: string[] = []
  let signed: any
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input, options) => {
    const url = new URL(String(input))
    calls.push(url.pathname)
    if (url.pathname === '/api/Resource') {
      return json(url.searchParams.get('id') === `hm://${id}` ? {type: 'comment', comment: live} : {type: 'not-found'})
    }
    const body = decode<{blobs: {data: Uint8Array}[]}>(options!.body as Uint8Array)
    signed = decode(body.blobs[0]!.data)
    return json({})
  })
  expect(await changeComment(keys, server, id, VERSION, {kind: 'edit', text: 'Still here'}, at + 1)).toMatchObject({ok: true, value: id})
  expect(calls).toEqual(['/api/Resource', '/api/PublishBlobs'])
  expect(String(signed.replyParent)).toBe(PARENT)
  expect(String(signed.threadRoot)).toBe(VERSION)
  expect(signed.body[0].text).toBe('Still here')
})
