import {expect, test} from 'bun:test'
import {decode, encode} from '../../src/crypto/cbor'
import {keyPairFromPrivateKey, reviseComment, signerFromKeyPair} from '../../src/crypto/index'
import {changeComment, loadCommentForEdit, loadCommentHistory, loadDiscussions, loadThread} from '../../src/discuss/load'
import {saveKey} from '../../src/identity/index'
import {api} from '../../src/read/client'
import {bookmarkRef, bookmarkUid, oldVersion} from './read-fixture'
import {handle} from './routes'

const ref = bookmarkRef.slice('hm://'.length)
const root = 'z6MkuEUybFgDhSyrmvPMUbezRNH8hHdv8PYpg6PsTcrLXswS/z6A3zqSiLpTfq6'
const foreign = 'z6MkghLt1e8m1fmANsdJJco3aCLV8Xnigr5UWwC3u5iZFPd3/z6ABmJwg73c4Ty'

test('DISC08 is opt-in and the real discussion client can load, edit and delete its owned comment', async () => {
  // Use a real loopback HTTP listener without taking port 4790 from an Exact run.
  const server = Bun.serve({port: 0, hostname: '127.0.0.1', fetch: handle})
  const origin = `http://localhost:${server.port}`
  const control = (action: string, body: object) => fetch(`http://127.0.0.1:${server.port}/disc08/${action}`, {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
  })
  const listing = (id: string) => api(origin, 'ListComments', {targetId: {id}})
  const unrelated = `hm://${bookmarkUid}/bookmark-discussion`
  const snapshot = async (id: string) => (await loadThread(origin, id)).comments.map(c => [c.id, c.md, c.deleted])
  try {
    expect(await listing(bookmarkRef)).toEqual({comments: [], authors: {}})
    const existing = await listing(unrelated)
    expect(existing.comments).toHaveLength(2)
    expect((await control('assert', {state: 'initial'})).status).toBe(409)
    expect((await control('reset', {})).status).toBe(200)
    expect(await listing(unrelated)).toEqual(existing)
    expect((await api(origin, 'Resource', {id: bookmarkRef})).document.metadata.name).toBe('Latest fixture')
    const [discussion] = await loadDiscussions(origin, [ref])
    expect(discussion).toMatchObject({count: 2, threads: [{id: root, md: 'Current text', edited: true, replies: 1}]})
    expect(await snapshot(root)).toEqual([[root, 'Current text', false], [foreign, 'Foreign reply', false]])
    const before = await loadCommentForEdit(origin, root)
    const originalHistory = await loadCommentHistory(origin, root)
    expect(originalHistory.versions.map(v => v.md)).toEqual(['Current text', 'Original text'])
    expect(originalHistory.versions[0]?.id).toBe(before.version)

    const owner = keyPairFromPrivateKey(Buffer.from('QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUE', 'base64'))
    // Pass a correct envelope with damaged signed content; it must not advance state.
    const now = 1704067203000
    const {blobs} = await reviseComment({kind: 'edit', commentId: root, docId: {uid: bookmarkUid, path: ['bookmark-fixture']},
      docVersion: oldVersion, timestampMs: now, content: [{block: {id: 'disc08text', type: 'Paragraph', text: 'Updated text'}}],
    }, signerFromKeyPair(owner))
    const signed = decode<{sig: Uint8Array}>(blobs[0]!.data)
    signed.sig[0]! ^= 1
    const invalid = encode(signed)
    expect((await fetch(`${origin}/api/PublishBlobs`, {method: 'POST', body: encode({blobs: [{data: invalid}]})})).status).toBe(422)
    expect((await control('assert', {state: 'initial'})).status).toBe(200)

    const keys = new Map<string, string>()
    const store = {get: (key: string) => keys.get(key) ?? null, set: (key: string, value: string) => {keys.set(key, value)},
      forget: (key: string) => {keys.delete(key)}}
    saveKey(store, owner, 'Fixture owner', now)
    expect(await changeComment(store, origin, root, before.version, {kind: 'edit', text: 'Updated text'}, now)).toMatchObject({ok: true})
    expect((await control('assert', {state: 'updated'})).status).toBe(200)
    expect(await snapshot(root)).toEqual([[root, 'Updated text', false], [foreign, 'Foreign reply', false]])
    const updated = await loadCommentForEdit(origin, root)
    expect(updated.version).not.toBe(before.version)
    expect(updated.text).toBe('Updated text')
    expect((await loadCommentHistory(origin, root)).versions.map(v => v.md)).toEqual(['Updated text', 'Current text', 'Original text'])

    expect(await changeComment(store, origin, root, updated.version, {kind: 'delete'}, now + 1)).toMatchObject({ok: true})
    expect((await control('assert', {state: 'deleted'})).status).toBe(200)
    expect(await snapshot(root)).toEqual([[root, 'Comment deleted', true], [foreign, 'Foreign reply', false]])
    expect((await listing(bookmarkRef)).comments.map((c: {id: string}) => c.id)).toEqual([foreign])
    expect(await api(origin, 'Resource', {id: `hm://${root}`})).toEqual({type: 'not-found'})
    expect(await listing(unrelated)).toEqual(existing)

    expect((await control('reset', {})).status).toBe(200)
    expect((await listing(bookmarkRef)).comments[0].version).toBe(before.version)
    // A separate delete scenario can start at reset without doing the edit first.
    const deletion = await reviseComment({kind: 'delete', commentId: root, docId: {uid: bookmarkUid, path: ['bookmark-fixture']},
      docVersion: oldVersion, timestampMs: now,
    }, signerFromKeyPair(owner))
    expect((await fetch(`${origin}/api/PublishBlobs`, {method: 'POST', body: encode(deletion)})).status).toBe(200)
    expect((await control('assert', {state: 'deleted'})).status).toBe(200)
    expect((await control('reset', {enabled: false})).status).toBe(200)
    expect(await listing(bookmarkRef)).toEqual({comments: [], authors: {}})
  } finally {
    await control('reset', {enabled: false})
    server.stop(true)
  }
})
