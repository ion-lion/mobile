// Build with ./dev exact.mjs web-build, then run ./dev .tests/read-discussion-origin.mjs.
// For a separate development build directory, set EXACT_WEB_DIST for both commands.
import assert from 'node:assert/strict'
import {resolve} from 'node:path'

const app = resolve(import.meta.dirname, '..')
const exact = resolve(app, process.env.EXACT2 ?? '../exact')
process.env.EXACT_APP_DIR = app
const {open, textOf} = await import(resolve(exact, 'scripts/agent.mjs'))
const uid = 'z6MkuBbsB1HbSNXLvJCRCrPhimY6g7tzhr4qvcYKPuSZzhno'
const ref = `${uid}/discussion-origin`
const threadId = `${uid}/root`
const route = `/c/${threadId}`
const target = `hm://${ref}`
const cors = {'Access-Control-Allow-Origin': '*'}
const json = (value) => Response.json({json: value}, {headers: cors})
const reads = []

function site(name, count) {
  const comments = Array.from({length: count}, (_, i) => ({
    id: i === 0 ? threadId : `${uid}/root-${i}`,
    author: uid,
    targetAccount: uid,
    targetPath: '/discussion-origin',
    content: [{block: {id: 'b', type: 'Paragraph', text: `${name} comment ${i}`}}],
    createTime: (count - i) * 1000,
  }))
  return Bun.serve({hostname: '127.0.0.1', port: 0, fetch(req) {
    const url = new URL(req.url)
    const id = url.searchParams.get('id')
    switch (url.pathname) {
      case '/hm/api/config':
        return Response.json({registeredAccountUid: uid}, {headers: cors})
      case '/api/ListComments':
        assert.equal(JSON.parse(url.searchParams.get('targetId')).id, target)
        reads.push([name, 'list'])
        return json({comments})
      case '/api/ResourceMetadata':
        // The Seed Browser's site row names the page's site from its home document.
        if (id === `hm://${uid}`) return json({metadata: {name: `${name} site`}})
        assert.equal(id, target)
        reads.push([name, 'metadata'])
        return json({metadata: {name: `${name} document`}})
      case '/api/Resource':
        if (id === `hm://${threadId}`) {
          reads.push([name, 'comment'])
          return json({type: 'comment', comment: comments[0]})
        }
        assert.equal(id, target)
        return json({type: 'document', document: {metadata: {name: `${name} document`}, content: []}})
      default:
        return json({results: []})
    }
  }})
}

const a = site('A', 1)
const b = site('B', 4)
const originOf = async (s) => (await s.state()).derives.readContextServer
const settle = (s) => s.clock('settle')
const text = async (s, id) => {
  const {nodes} = await s.tree()
  const node = await s.find(id, false, true, nodes)
  return node ? textOf(nodes, node) : null
}
const start = (url, name) => open({host: 'web', app, url,
  storage: `discussion-origin-${name}-${process.pid}`, fresh: true, failFetch: 'https://hyper.media'})
let session
try {
  session = await start(`/d/${encodeURIComponent(`${a.url.origin}/hm/${ref}`)}`, 'trail')
  await settle(session)
  assert.equal(await text(session, 'doc-title'), 'A document')
  assert.equal(await text(session, 'discussion-count'), '1 comment')
  await session.tap('discussion-add')
  await settle(session)
  assert.equal(await originOf(session), a.url.origin)
  assert.equal(await text(session, 'compose-need-identity'), null)
  assert.equal(await text(session, 'compose-destination'),
    'This discussion is read-only here. Comments can only be posted to your configured server (https://hyper.media).')
  await session.back()
  await settle(session)

  // Open an originless discussion at configured B without replacing A's trail.
  // The same thread ID exists on both gateways.
  // Identity is a sheet over the page in the Seed Browser.
  await session.tap('trail-identity')
  await settle(session)
  await session.tap('me-server')
  await settle(session)
  await session.type('me-server-input', b.url.origin)
  await session.tap('me-server-connect')
  await settle(session)
  assert.equal((await session.state()).slots.server, b.url.origin)
  await session.back()
  await settle(session)
  await session.tap('me-done')
  await settle(session)
  assert.equal(await originOf(session), a.url.origin)
  // Search and go opens from Page details (the address pill) on a Seed page.
  await session.tap('trail-address')
  await settle(session)
  await session.tap('details-search')
  await settle(session)
  await session.type('site-url', `${target}/:comments`)
  await session.tap('site-url-open')
  await settle(session)
  assert.equal(await originOf(session), b.url.origin)
  assert.equal(await text(session, 'all-title'), '4 comments')
  await session.tap('all-thread-0')
  await settle(session)
  assert.equal(await originOf(session), b.url.origin)
  assert.equal(await text(session, 'thread-root'), 'B comment 0')
  assert.equal(await text(session, 'thread-doc'), 'B document')
  assert.ok(reads.some(([name, kind]) => name === 'B' && kind === 'metadata'))
  assert.ok(!reads.some(([name, kind]) => name === 'A' && kind !== 'list'), 'thread must not read A')
  await session.back()
  await settle(session)
  assert.equal(await text(session, 'all-title'), '4 comments')
  await session.back()
  await settle(session)
  assert.equal(await text(session, 'discussion-count'), '1 comment')
  await session.close()
  session = undefined

  // The scoped route also works without the source discussion or an existing trail.
  session = await start(`${route}?bookmarkServer=${encodeURIComponent(b.url.origin)}`, 'direct')
  await settle(session)
  assert.equal(await text(session, 'thread-root'), 'B comment 0')
  console.log('PASS: equal refs/IDs on two gateways, scoped compose/thread, Back, and direct thread entry')
} finally {
  try { await session?.close() } finally { a.stop(true); b.stop(true) }
}
