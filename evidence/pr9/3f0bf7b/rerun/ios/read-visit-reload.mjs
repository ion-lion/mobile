// Build with `bun exact.mjs web-build`, then run `bun .tests/read-visit-reload.mjs` with the same EXACT2.
import assert from 'node:assert/strict'
import {resolve} from 'node:path'

const app = process.env.SEED_EXACT_APP
const exact = resolve(app, process.env.EXACT2 ?? '../exact')
process.env.EXACT_APP_DIR = app
const {open, textOf} = await import(resolve(exact, 'scripts/agent.mjs'))
const uid = 'z6MkuBbsB1HbSNXLvJCRCrPhimY6g7tzhr4qvcYKPuSZzhno'
const ref = `hm://${uid}/read-visit`
const cors = {'Access-Control-Allow-Origin': '*'}
const json = (value) => Response.json({json: value}, {headers: cors})
const doc = (name) => json({type: 'document', document: {metadata: {name}, authors: [], content: [
  {block: {id: 'body', type: 'Paragraph', text: 'Visit body'}},
]}})
let reads = 0
let hold
const fixture = Bun.serve({hostname: '127.0.0.1', port: 0, idleTimeout: 0, fetch(req) {
  const url = new URL(req.url)
  if (url.pathname !== '/api/Resource') return json({results: []})
  assert.equal(url.searchParams.get('id'), ref)
  reads++
  return hold?.promise ?? new Response('', {status: 503, headers: cors})
}})
const origin = fixture.url.origin
const address = `${origin}/hm/${uid}/read-visit`
const defer = () => {
  const {promise, resolve} = Promise.withResolvers()
  hold = {promise, resolve}
  return resolve
}
let session
try {
  session = await open({host: 'ios', app, url: `/d/${encodeURIComponent(address)}`,
    storage: `read-visit-${process.pid}`, env: {EXACT_AGENT_STORAGE_FRESH: '1'}, failFetch: 'https://hyper.media'})
  const settle = async () => {await session.clock('settle'); await session.clock('data')}
  const text = async (id) => {
    const {nodes} = await session.tree()
    const node = await session.find(id, false, true, nodes)
    return node ? textOf(nodes, node) : null
  }
  const untilReads = async (want) => {
    for (let i = 0; i < 500 && reads < want; i++) await Bun.sleep(10)
    assert.equal(reads, want)
  }

  await settle()
  assert.equal(await text('doc-error'), address)
  assert.equal((await session.state()).derives.readLookupServer, origin)
  const retryDone = defer()
  const {nodes}=await session.tree(); const err=await session.find('doc-error', true,true,nodes); const parent=n=>nodes.find(x=>x.id===n.parent); const pane=n=>{while(n && n.props.testId!=='doc-content') n=parent(n); return n}; const retry=nodes.find(n=>n.props.testId==='retry' && pane(n)===pane(err)); await session.tap(retry.id)
  await untilReads(2)
  const retryState = await session.state()
  assert.ok(retryState.pending.some(p => p.name === 'docLoad'))
  assert.equal(await text('doc-error'), address, 'a settled error must stay visible while Retry is pending')
  assert.equal(await text('doc-loading'), null)
  assert.equal(retryState.slots.trailCommitted, '')
  assert.deepEqual(retryState.derives.readAckPages, [])
  retryDone(doc('First successful visit'))
  await settle()
  assert.equal(await text('doc-title'), 'First successful visit')
  assert.equal(await text('doc-error'), null)
  const first = (await session.state()).slots.trail.token

  await session.tap('open-site')
  await settle()
  assert.equal(reads, 2, 'opening a modal must not fetch the covered reader')
  const secondDone = defer()
  await session.type('site-url', address)
  await session.tap('site-url-open')
  // A web clock jump that starts a request waits for it. Inspect the app while
  // that jump is in flight, then release the response before awaiting the jump.
  const landing = (async () => {
    for (let i = 0; i < 16 && reads < 3; i++) await session.clock('+2')
  })()
  await untilReads(3)
  const secondState = await session.state()
  assert.notEqual(secondState.slots.trail.token, first)
  assert.equal(secondState.slots.trailCommitted, '')
  assert.deepEqual(secondState.derives.readAckPages, [])
  assert.equal(await text('doc-title'), 'Document', 'same address in another visit must not display the earlier success')
  assert.ok(secondState.pending.some(p => p.name === 'docLoad'), JSON.stringify({pending: secondState.pending, page: secondState.resources.docLoad, kept: secondState.slots.readSettledDoc}))
  assert.equal(await text('doc-error'), null)
  secondDone(doc('Second successful visit'))
  await landing
  await settle()
  assert.equal(await text('doc-title'), 'Second successful visit')
  console.log('PASS: explicit gateway, held Retry, covered fetch suppression, and same-address visit isolation')
} finally {
  hold?.resolve(new Response('', {status: 503, headers: cors}))
  try { await session?.close() } finally { fixture.stop(true) }
}
