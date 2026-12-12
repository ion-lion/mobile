// US-DISC-08 Edit or delete my comment.
// https://hyper.media/hm/z6MktvG6kqNn52qjFnQNpZp731QrrY5hhKHLNu238b7QzaPK/mobile/user-workflows/discussion/edit-or-delete-my-comment
import {cidFromBytes} from '../../src/crypto/blob.ts'
import {decode} from '../../src/crypto/cbor.ts'
import {commentRecordIdFromBlob} from '../../src/crypto/comment.ts'
import {keyPairFromMnemonic} from '../../src/crypto/primitives.ts'

const mnemonic = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const owner = keyPairFromMnemonic(mnemonic).accountId
const reader = 'z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53'
const rootId = `${owner}/z6A3zqSiLpTfq6`
const replyId = `${reader}/z6ABmJwg73c4Ty`
const title = 'Discussion story fixture'
const original = 'Meet at the east gate.'
const corrected = 'Meet at the west gate.'
const replyText = 'I will bring a lamp.'
const oldReply = 'I will bring a torch.'
const archiveWarning = 'You will publicly delete this comment, although other peers may have already archived it.'

// The shared story server cannot publish comment revisions. Keep this fixture in memory on a private loopback port;
// the app still signs and POSTs real revision envelopes. No writes to a hosted site, even during nightly runs.
function startFixture() {
  const version = (text) => cidFromBytes(new TextEncoder().encode(text)).toString()
  const docVersion = version(title)
  const content = (text) => [{block: {id: 'text', type: 'Paragraph', text}}]
  const record = (id, author, text) => ({
    id, author, version: version(text), targetAccount: reader, targetVersion: docVersion,
    createTime: '2025-01-01T12:00:00Z', content: content(text),
  })
  let root = record(rootId, owner, original)
  let deleted = false
  const reply = {
    ...record(replyId, reader, replyText), updateTime: '2025-01-02T12:00:00Z',
    replyParent: rootId, replyParentVersion: root.version, threadRoot: rootId, threadRootVersion: root.version,
  }
  const earlierReply = {...reply, version: version(oldReply), updateTime: reply.createTime, content: content(oldReply)}
  const metadata = {name: title}
  const authors = {[owner]: {metadata: {name: 'Story author'}}, [reader]: {metadata: {name: 'Story reader'}}}
  const api = (json) => Response.json({json})
  return Bun.serve({hostname: '127.0.0.1', port: 0, async fetch(req) {
    const url = new URL(req.url)
    const id = url.searchParams.get('id')
    if (req.method === 'POST' && url.pathname === '/api/PublishBlobs') {
      try {
        const {blobs} = decode(new Uint8Array(await req.arrayBuffer()))
        const bytes = blobs[0].data
        const blob = decode(bytes)
        if (deleted || blobs.length !== 1 || await commentRecordIdFromBlob(bytes) !== rootId ||
            blob.path !== '' || String(blob.version[0]) !== docVersion || blob.sig.length !== 64) {
          return new Response('Unexpected revision', {status: 422})
        }
        if (blob.body.length === 0) deleted = true
        else if (blob.body.length === 1 && blob.body[0].type === 'Paragraph' && typeof blob.body[0].text === 'string') {
          root = {...root, version: cidFromBytes(bytes).toString(), updateTime: new Date().toISOString(), content: content(blob.body[0].text)}
        } else return new Response('Unexpected revision body', {status: 422})
        return api({})
      } catch {
        return new Response('Invalid revision envelope', {status: 400})
      }
    }
    if (req.method !== 'GET') return new Response(null, {status: 405})
    switch (url.pathname) {
      case '/hm/api/config': return Response.json({registeredAccountUid: reader})
      case '/api/Resource':
        if (id === `hm://${reader}`) return api({type: 'document', document: {account: reader, path: '', version: docVersion, metadata, content: []}})
        if (id === `hm://${rootId}`) return api(deleted ? {type: 'tombstone'} : {type: 'comment', comment: root})
        if (id === `hm://${replyId}`) return api({type: 'comment', comment: reply})
        break
      case '/api/ResourceMetadata':
        if (id === `hm://${reader}`) return api({metadata})
        break
      case '/api/ListComments':
        if (JSON.parse(url.searchParams.get('targetId') ?? '{}')?.id === `hm://${reader}`) {
          return api({comments: deleted ? [reply] : [root, reply], authors})
        }
        return api({comments: [], authors: {}})
      case '/api/ListCommentVersions':
        if (id === rootId) return api({versions: [root]})
        if (id === replyId) return api({versions: [reply, earlierReply]})
        break
    }
    return new Response(null, {status: 404})
  }})
}

async function holdComment(t, target) {
  await t.see(target)
  await t.session.tap(target, {contextmenu: true})
  await t.settle()
}

// The closed confirmation also contains a button named Delete. Resolve menu
// actions only among the siblings of Bookmark, never by a global text match.
async function menuAction(t, label) {
  const {nodes} = await t.session.tree()
  const bookmark = await t.session.find('thread-bookmark', true, true, nodes)
  const menu = []
  for (const node of nodes.slice(nodes.indexOf(bookmark))) {
    if (node.depth < bookmark.depth) break
    menu.push(node)
  }
  return t.session.find(label, false, true, menu)
}

export default {
  id: 'US-DISC-08',
  title: 'Edit or delete my comment',
  story: 'mobile/user-workflows/discussion/edit-or-delete-my-comment',
  async run(t) {
    const server = startFixture()
    const host = `127.0.0.1:${server.port}`
    try {
      await t.step('Press and hold my comment, then choose Edit', async () => {
        await t.tap('start-identity')
        await t.tap('me-server')
        await t.type('me-server-input', `http://${host}`)
        await t.tap('me-server-connect')
        await t.back()
        await t.expectText('me-server-host', host)
        await t.tap('me-import')
        await t.type('me-import-text', mnemonic)
        await t.tap('me-import-save')
        await t.see('me-current-name')
        await t.tap('me-done')
        await t.tap('open-site')
        await t.type('site-url', `hm://${reader}`)
        await t.tap('site-url-open')
        await t.expectText('doc-title', title)
        await t.tap('thread-0')
        await t.expectText('thread-root', original)
        await holdComment(t, 'thread-comment-0')
        await t.expectText('thread-bookmark', 'Bookmark')
        await t.see('Copy link')
        t.check(await menuAction(t, 'Delete'), 'The owner can delete this comment')
        await t.tap('Edit')
        await t.see('Edit comment')
        await t.expectText('revision-text', original)
        await t.expectText('revision-close', 'Cancel')
        await t.expectText('revision-save', 'Save')
      })
      await t.step('Correct the text and Save; the comment now says Edited', async () => {
        await t.type('revision-text', corrected)
        await t.tap('revision-save')
        await t.see('thread-root-edited')
        await t.expectText('thread-root', corrected)
      })
      await t.step('Delete the comment; the reply stays in the thread', async () => {
        await holdComment(t, 'thread-comment-0')
        const remove = await menuAction(t, 'Delete')
        t.check(remove, 'Delete must be in the comment menu')
        await t.tap(remove.id)
        await t.see('Delete this comment?')
        await t.see(archiveWarning)
        await t.expectText('revision-delete-cancel', 'Cancel')
        await t.tap('revision-delete-confirm')
        await t.expectText('thread-root', 'Comment deleted')
        await t.gone('thread-root-edited')
        await t.expectText('thread-reply-1', replyText)
      })
      await t.step('Tap Edited on the reply and read its original version', async () => {
        await t.tap('thread-reply-1-edited')
        await t.see('Edit history')
        await t.see('Edited once')
        await t.expectText('revision-version-1', /^Original · \S/)
        await t.tap('revision-version-1')
        await t.expectText('revision-version-body', oldReply)
        await t.tap('revision-latest')
        await t.expectText('revision-version-body', replyText)
        await t.tap('revision-close')
        await holdComment(t, 'thread-comment-1')
        await t.see('thread-bookmark')
        await t.see('Copy link')
        for (const action of ['Edit', 'Delete']) {
          const node = await menuAction(t, action)
          t.check(!node || node.inactive, `${action} must not be offered for another person's comment`)
        }
      })
    } finally {
      server.stop(true)
    }
  },
}
