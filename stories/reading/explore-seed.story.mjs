// US-READ-23. Run against a development build installed on the assigned iOS simulator:
// EXACT2=/path/to/exact EXACT_SIM=<udid> ./dev stories/reading/explore-seed.story.mjs
// Optional: EXPLORE_EVIDENCE=/absolute/dir to capture PNGs. Record with simctl separately.
import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {decode} from '../../src/crypto/cbor.ts'
import {readFixture} from '../../tools/test-server/read-fixture.ts'
import {createRead15Fixture, fixtureUid} from '../../tools/test-server/read15.ts'

assert.ok(process.env.EXACT_SIM, 'Set EXACT_SIM to the assigned simulator UDID')
const app = resolve(import.meta.dirname, '../..')
const exact = resolve(app, process.env.EXACT2 ?? '../exact')
process.env.EXACT_APP_DIR = app
const {open, textOf} = await import(join(exact, 'scripts/agent.mjs'))
const evidence = process.env.EXPLORE_EVIDENCE && resolve(process.env.EXPLORE_EVIDENCE)
if (evidence) await mkdir(evidence, {recursive: true})

const primary = createRead15Fixture()
const secondary = createRead15Fixture('secondary')
const searches = [[], []]
let failExplore = false
let filterReads = 0
const gateway = (fixture, i) => Bun.serve({hostname: '127.0.0.1', port: 0, async fetch(req) {
  const url = new URL(req.url)
  if (url.pathname === '/api/Search' && req.method === 'GET') {
    const query = url.searchParams.get('query')
    searches[i].push(query)
    if (i === 1 && query === 'origin fixture explore' && failExplore) {
      return Response.json({error: 'Injected Search outage'}, {status: 503})
    }
  }
  if (url.pathname === '/api/QueryDocuments' && req.method === 'POST') {
    const {filter} = decode(new Uint8Array(await req.arrayBuffer()))
    const document = {account: fixtureUid, path: '/ion', metadata: {name: 'Clerk', Status: 'Published'}}
    if (i === 0) return Response.json({documents: [document]})
    const rule = filter?.and?.filters.find(part => part.comparison)?.comparison
    if (rule?.key === 'Status' && rule.operator === 'EQUAL' && rule.value?.stringValue === 'Published') {
      filterReads++
      return Response.json({documents: [document]})
    }
    return Response.json({error: 'Unexpected Explore predicate'}, {status: 400})
  }
  if (i === 0 && url.pathname === '/api/ListAccounts') return readFixture(url)
  return fixture.handle(req)
}})
const first = gateway(primary, 0)
let second, session
try {
  second = gateway(secondary, 1)
  const home = `http://127.0.0.1:${first.port}`
  const reader = `http://127.0.0.1:${second.port}`
  session = await open({host: 'ios', app, storage: `explore-story-${process.pid}`,
    env: {EXACT_AGENT_STORAGE_FRESH: '1'}, timing: 'platform', chrome: 'platform'})
  const state = async key => {
    const {slots, derives} = await session.state()
    return slots[key] ?? derives[key]
  }
  const find = async id => {
    const {nodes} = await session.tree()
    const node = await session.find(id, false, false, nodes)
    return node && {text: textOf(nodes, node)}
  }
  const until = async (label, check) => {
    const deadline = performance.now() + 20_000
    do {
      await session.clock('data')
      await session.clock('settle')
      if (await check()) return
    } while (performance.now() < deadline)
    assert.fail(`Timed out waiting for ${label}`)
  }
  const see = (id, expected) => until(expected ?? id, async () => {
    const node = await find(id)
    return node && (expected === undefined || node.text === expected)
  })
  const tap = async id => { await see(id); await session.tap(id) }
  const shot = async name => { if (evidence) await session.screenshot(join(evidence, `${name}.png`), true) }
  const assertOrigin = (query, atLeast = 1) => {
    assert.equal(searches[0].includes(query), false, 'Configured default must not receive the query')
    assert.ok(searches[1].filter(q => q === query).length >= atLeast, 'Reading origin must receive the query')
  }

  console.log('Configure a default gateway and open Explore from Start (signed out)')
  await tap('start-identity')
  await tap('me-server')
  await see('me-server-input')
  await session.type('me-server-input', home)
  await tap('me-server-connect')
  await until('configured default', async () => await state('server') === home)
  await session.back()
  await tap('me-done')
  await tap('start-explore')
  await see('explore-title', 'Explore')
  await see('explore-landing-Your spaces')
  await shot('explore-landing')
  await tap('explore-see-all-Your spaces')
  await see('explore-local-controls-note', 'Sort and filters aren’t available for saved spaces.')
  assert.ok(!(await find('explore-sort')))
  assert.ok(!(await find('explore-filters')))
  await shot('explore-saved-spaces')
  await tap('trail-back')

  console.log('Open the second gateway; quick Search and go must open a result from that gateway')
  await tap('open-site')
  await see('site-url')
  await session.type('site-url', `${reader}/hm/${fixtureUid}/mobile`)
  await tap('site-url-open')
  await see('block-0', 'Second site: READ15 source document on the nondefault site.')
  const quickSearch = async query => {
    await tap('trail-address')
    await tap('details-search')
    await see('site-url')
    await session.type('site-url', query)
    await see('search-hit-0-title', 'Second site search match')
    assertOrigin(query)
  }
  await quickSearch('origin fixture quick')
  await shot('search-reading-origin')
  await tap('search-hit-0')
  await see('block-0', 'Second site: READ15 agent publication content.')
  await tap('trail-back')
  await see('block-0', 'Second site: READ15 source document on the nondefault site.')

  console.log('See all results preserves origin and query across a result visit, Back and Retry')
  const query = 'origin fixture explore'
  await quickSearch(query)
  await tap('search-explore')
  await see('explore-title', 'Explore')
  await see('explore-result-0')
  assertOrigin(query, 2)
  assert.equal((await state('trail')).server, reader)
  await tap('explore-result-0')
  await see('block-0', 'Second site: READ15 agent publication content.')
  await tap('trail-back')
  await see('explore-result-0')
  assert.equal((await state('exploreVisit')).query, query)
  failExplore = true
  await tap('explore-scope-Documents')
  await see('explore-error')
  await shot('explore-retry')
  failExplore = false
  await tap('retry')
  await see('explore-result-0')
  await tap('explore-filters')
  await see('explore-filter-title')
  await shot('explore-filters')
  await session.type('explore-filter-key', 'Status')
  await session.type('explore-filter-value', 'Published')
  await tap('explore-filter-apply')
  await see('explore-clear-filters')
  await see('explore-result-0')
  assert.ok(filterReads > 0, 'The reading origin evaluated the applied filter')
  await tap('explore-clear-filters')
  await see('explore-result-0')
  assertOrigin(query)
  console.log('PASS US-READ-23 native walkthrough')
} finally {
  try { await session?.close() } finally {
    first.stop(true)
    second?.stop(true)
  }
}
