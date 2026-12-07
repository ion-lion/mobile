import {base58btc} from 'multiformats/bases/base58'
import {cidFromBytes, keyPairFromPrivateKey, reviseComment, signerFromKeyPair, verifyBlob} from '../../src/crypto/index'
import {decode} from '../../src/crypto/cbor'
import {bookmarkRef, bookmarkUid, oldVersion} from './read-fixture'

// Overlay only the discussion on localhost's existing bookmark document. It starts disabled.
const owner = keyPairFromPrivateKey(Buffer.from('QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUE', 'base64'))
const guest = keyPairFromPrivateKey(new Uint8Array(32).fill(0x42))
const rootTsid = 'z6A3zqSiLpTfq6'
const rootId = `${owner.accountId}/${rootTsid}`
const replyId = `${guest.accountId}/z6ABmJwg73c4Ty`
const docPath = '/bookmark-fixture'
const docId = {uid: bookmarkUid, path: [docPath.slice(1)]}
// The discussion was started on the existing archived edition, which has a real CID.
const targetVersion = oldVersion
const authors = {
  [owner.accountId]: {metadata: {name: 'Fixture owner'}},
  [guest.accountId]: {metadata: {name: 'Fixture guest'}},
}
const api = (json: unknown) => Response.json({json})
const reject = (error: string, status: number) => Response.json({error}, {status})
const content = (text: string) => [{block: {id: 'disc08text', type: 'Paragraph' as const, text}}]
const startTime = Date.UTC(2024, 0, 1)
const placement = {targetAccount: bookmarkUid, targetPath: docPath, targetVersion}

async function initialDiscussion() {
  async function seed(commentId: string, text: string, timestampMs: number, parent?: string) {
    const {blobs} = await reviseComment({
      kind: 'edit', commentId, content: content(text), docId, docVersion: targetVersion, timestampMs,
      replyParentVersion: parent, threadRootVersion: parent,
    }, signerFromKeyPair(parent ? guest : owner))
    return {
      ...placement, id: commentId, author: commentId.split('/')[0]!,
      version: cidFromBytes(blobs[0]!.data).toString(), content: content(text),
      createTime: parent ? timestampMs : startTime, updateTime: timestampMs,
    }
  }
  const original = await seed(rootId, 'Original text', startTime)
  const current = await seed(rootId, 'Current text', startTime + 1000)
  const reply = {
    ...await seed(replyId, 'Foreign reply', startTime + 2000, current.version),
    replyParent: rootId, threadRoot: rootId, replyParentVersion: current.version, threadRootVersion: current.version,
  }
  return {versions: [current, original], reply, state: 'initial' as 'initial' | 'updated' | 'deleted'}
}

type Discussion = Awaited<ReturnType<typeof initialDiscussion>>
let active: Discussion | null = null

function read(url: URL, discussion: Discussion): Response | null {
  const id = url.searchParams.get('id')
  switch (url.pathname) {
    case '/api/ListComments': {
      const raw = url.searchParams.get('targetId')
      if (!raw) return null
      let target: {id?: string} | null
      try { target = JSON.parse(raw) } catch { return null }
      if (target?.id !== bookmarkRef) return null
      const comments = discussion.state === 'deleted' ? [discussion.reply] : [discussion.versions[0], discussion.reply]
      return api({comments, authors})
    }
    case '/api/Resource':
      if (id === `hm://${rootId}`)
        // Like the daemon's deleted winner: the reply still points to this ID, and history provides placement.
        return api(discussion.state === 'deleted' ? {type: 'not-found'} : {type: 'comment', comment: discussion.versions[0]})
      if (id === `hm://${replyId}`) return api({type: 'comment', comment: discussion.reply})
      return null
    case '/api/ListCommentVersions':
      if (id === rootId) return api({versions: discussion.versions})
      if (id === replyId) return api({versions: [discussion.reply]})
      return null
    case '/api/ResourceMetadata':
      return id === bookmarkRef ? api({metadata: {name: 'Latest fixture'}}) : null
    default:
      return null
  }
}

async function publish(req: Request, discussion: Discussion): Promise<Response | null> {
  let entries: {data: Uint8Array; cid?: string; blob: Record<string, unknown>}[]
  try {
    const {blobs} = decode<{blobs: {data: Uint8Array; cid?: string}[]}>(new Uint8Array(await req.arrayBuffer()))
    entries = blobs.map(entry => ({...entry, blob: decode<Record<string, unknown>>(entry.data)}))
  } catch {
    return null // Existing non-DISC08 publish handlers still own their requests and errors.
  }
  const account = (value: unknown) => value instanceof Uint8Array ? base58btc.encode(value) : ''
  const belongsToDoc = (blob: Record<string, unknown>) => blob.path === docPath && account(blob.space) === bookmarkUid
  const entry = entries.find(({blob}) => blob?.type === 'Comment' &&
    (belongsToDoc(blob) || (blob.id === rootTsid && account(blob.signer) === owner.accountId)))
  if (!entry) return null
  if (active !== discussion) return reject('DISC08 was reset during publish', 409)
  const {blob, data} = entry
  const version = cidFromBytes(data).toString()
  if (entries.length !== 1 || (entry.cid !== undefined && entry.cid !== version) ||
      blob.id !== rootTsid || !belongsToDoc(blob) || account(blob.signer) !== owner.accountId || !verifyBlob(data) ||
      !Array.isArray(blob.version) || blob.version.length !== 1 || String(blob.version[0]) !== targetVersion ||
      blob.replyParent !== undefined || blob.threadRoot !== undefined || blob.visibility !== undefined || !Array.isArray(blob.body)) {
    return reject('Expected a signed revision of the DISC08 root on its original document version', 422)
  }
  const ts = typeof blob.ts === 'number' || typeof blob.ts === 'bigint' ? Number(blob.ts) : NaN
  if (!Number.isSafeInteger(ts) || ts < 0) return reject('Invalid comment timestamp', 422)
  const current = discussion.versions[0]!
  if (discussion.state !== 'deleted' && blob.body.length === 0) {
    discussion.state = 'deleted'
    return api({})
  }
  const block = blob.body[0]
  if (discussion.state !== 'initial' || blob.body.length !== 1 || block?.type !== 'Paragraph' ||
      block.id !== current.content[0]!.block.id || block.text !== 'Updated text' ||
      !Array.isArray(block.children) || block.children.length !== 0 ||
      !Array.isArray(block.annotations) || block.annotations.length !== 0) {
    return reject('Expected an edit to Updated text or deletion of a live comment', 409)
  }
  // Keep history in order even when the contract runner's clock is pinned before the seeded history.
  discussion.versions.unshift({...current, version, content: content(block.text), updateTime: Math.max(ts, current.updateTime + 1)})
  discussion.state = 'updated'
  return api({})
}

export async function handleDisc08Fixture(req: Request, url: URL): Promise<Response | null> {
  if (url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') return null
  if (req.method === 'POST' && url.pathname === '/disc08/reset') {
    const {enabled} = await req.json().catch(() => ({})) ?? {}
    active = enabled === false ? null : await initialDiscussion()
    return Response.json({ok: true, enabled: active !== null})
  }
  if (req.method === 'POST' && url.pathname === '/disc08/assert') {
    const {state} = await req.json().catch(() => ({})) ?? {}
    const actual = active?.state ?? 'disabled'
    const ok = !!active && actual === state
    return Response.json({ok, state: actual}, {status: ok ? 200 : 409})
  }
  if (!active || url.hostname !== 'localhost') return null
  if (req.method === 'GET') return read(url, active)
  if (req.method === 'POST' && url.pathname === '/api/PublishBlobs') return publish(req.clone(), active)
  return null
}
