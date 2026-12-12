// Build the target checkout's web dist first. Run ./dev /path/to/this/file with
// EXACT_APP_DIR and EXACT_WEB_DIST pointing at that checkout and its dist.
import assert from 'node:assert/strict'
import {resolve} from 'node:path'

const app = resolve(process.env.EXACT_APP_DIR ?? resolve(import.meta.dirname, '..'))
process.env.EXACT_APP_DIR = app
const {open, textOf} = await import(resolve(app, process.env.EXACT2 ?? '../exact', 'scripts/agent.mjs'))
const uid = 'z6MkuBbsB1HbSNXLvJCRCrPhimY6g7tzhr4qvcYKPuSZzhno'
const ref = `${uid}/listed-offline`
const body = 'This thread was listed before disconnect.'
const version = 'bafy2bzacea5urj2exshdxb3hkpyhps3lfxgrobjv3twllfb3sv5hobveevxgu'
const comment = {id: `${uid}/root`, version, author: uid, targetAccount: uid, targetPath: '/listed-offline', createTime: 1000,
  content: [{block: {id: 'b', type: 'Paragraph', text: body}}]}
const headers = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Cache-Control': 'no-store'}
const json = value => Response.json({json: value}, {headers})
let lists = 0
const gateway = Bun.serve({hostname: '127.0.0.1', port: 0, fetch(req) {
  const url = new URL(req.url)
  if (req.method === 'OPTIONS') return new Response(null, {headers})
  if (req.method !== 'GET') return new Response(null, {status: 405, headers})
  switch (url.pathname) {
    case '/hm/api/config': return Response.json({registeredAccountUid: uid}, {headers})
    case '/api/ListComments':
      if (JSON.parse(url.searchParams.get('targetId')).id !== `hm://${ref}`) return json({comments: []})
      lists++
      return json({comments: [comment]})
    case '/api/ResourceMetadata': return json({metadata: {name: 'Fixture document'}})
    case '/api/Resource': return url.searchParams.get('id') === `hm://${comment.id}` ? json({type: 'comment', comment}) :
      json({type: 'document', document: {version, metadata: {name: 'Fixture document'}, content: []}})
    default: return json({})
  }
}})
let s, disconnected = false
try {
  s = await open({host: 'web', app, webDist: process.env.EXACT_WEB_DIST, url: '/me/server',
    storage: `listed-offline-${crypto.randomUUID()}`, env: {EXACT_AGENT_STORAGE_FRESH: '1'}, failFetch: 'https:'})
  const settle = () => s.clock('settle')
  const text = async id => {
    const {nodes} = await s.tree()
    const node = await s.find(id, false, true, nodes)
    return node ? textOf(nodes, node) : null
  }
  await settle()
  await s.type('me-server-input', gateway.url.origin)
  await s.tap('me-server-connect')
  await settle()
  assert.equal((await s.state()).slots.server, gateway.url.origin)
  // Identity is a sheet in the Seed Browser: leave the server screen, then close the sheet.
  await s.back()
  await settle()
  await s.tap('me-done')
  await settle()
  await s.type('app', `/comments/${encodeURIComponent(ref)}`)
  await settle()
  assert.equal(await text('all-title'), '1 comment')
  const row = await text('all-thread-0')
  assert.ok(row?.includes(body), `unexpected listed row: ${row}`)
  assert.ok(lists > 0, 'list was served by this run’s gateway')
  console.log(JSON.stringify({app, origin: gateway.url.origin, lists, row}))
  await gateway.stop(true)
  disconnected = true
  await s.tap('all-thread-0')
  await settle()
  assert.equal(await text('thread-title'), 'Thread')
  const root = await text('thread-root')
  console.log(JSON.stringify({disconnected, root, screen: await text('comment-thread')}))
  assert.equal(root, body, 'listed thread body should remain readable after disconnect')
  console.log('PASS: listed thread body available offline')
} finally {
  if (!disconnected) await gateway.stop(true)
  await s?.close()
}
