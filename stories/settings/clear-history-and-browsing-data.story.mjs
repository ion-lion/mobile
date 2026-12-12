// Run against the freshly built iOS simulator app:
// EXACT_SIM=<udid> EXACT2=../exact ./dev stories/settings/clear-history-and-browsing-data.story.mjs
// Record the same simulator separately with simctl io recordVideo.
import assert from 'node:assert/strict'
import {resolve} from 'node:path'

const app = resolve(import.meta.dirname, '../..')
assert.ok(process.env.EXACT_SIM, 'Set EXACT_SIM to the assigned simulator')
process.env.EXACT_APP_DIR = app
const {open, textOf} = await import(resolve(app, process.env.EXACT2 ?? '../exact', 'scripts/agent.mjs'))
let seed = true
const reports = []
let cacheVersion = 0
const fixture = Bun.serve({hostname: '127.0.0.1', port: 0, fetch(req) {
  const {pathname, searchParams} = new URL(req.url)
  if (pathname === '/cache') return new Response(String(++cacheVersion), {headers: {'Cache-Control': 'public, max-age=3600'}})
  if (pathname === '/report') {
    reports.push({page: searchParams.get('page'), storage: searchParams.get('storage'), cache: searchParams.get('cache'),
      cookie: (req.headers.get('Cookie') ?? '').split('; ').includes('privacy=fixture')})
    return new Response(null, {status: 204, headers: {'Cache-Control': 'no-store'}})
  }
  if (pathname !== '/a' && pathname !== '/b') return new Response(null, {status: 404})
  const start = seed
  seed = false
  return new Response(`<!doctype html><title>Privacy test website</title><h1>Privacy test website ${pathname}</h1>
    <p id="session"></p><script>
    if (${start}) { document.cookie = 'privacy=fixture; Path=/; SameSite=Lax'; localStorage.setItem('privacy', 'fixture'); }
    const storage = localStorage.getItem('privacy') ?? 'absent';
    document.querySelector('#session').textContent = storage === 'fixture' ? 'Signed in' : 'Signed out';
    fetch('/cache').then(r => r.text()).then(cache => fetch('/report?' + new URLSearchParams({page: location.pathname, storage, cache}), {cache: 'no-store'}));
    </script>`, {headers: {'Content-Type': 'text/html', 'Cache-Control': 'no-store'}})
}})

let session
const state = async key => (await session.state()).slots[key]
const text = async id => {
  const {nodes} = await session.tree()
  const node = await session.find(id, false, false, nodes)
  return node ? textOf(nodes, node) : undefined
}
const until = async (label, check) => {
  const deadline = performance.now() + 20000
  while (performance.now() < deadline) {
    if (await check()) return
    await Bun.sleep(100)
  }
  assert.fail(`Timed out: ${label}`)
}
const tap = async id => {
  await until(`${id} enabled`, async () => {
    const node = await session.find(id, false, false)
    return !!node && node.props?.disabled !== true && node.props?.disabled !== 'true'
  })
  await session.tap(id)
}
const assertReport = async (after, page, signedIn) => {
  await until(`guest report for ${page}`, () => reports.slice(after).some(r => r.page === page))
  const report = reports.slice(after).find(r => r.page === page)
  assert.equal(report.cookie, signedIn)
  assert.equal(report.storage, signedIn ? 'fixture' : 'absent')
  return report
}
const site = async page => {
  await tap('open-site')
  await until('site address input', async () => !!await session.find('site-url', false, false))
  await session.type('site-url', `http://127.0.0.1:${fixture.port}${page}`)
  await tap('site-url-browse')
}
const privacy = async () => {
  await tap('trail-identity')
  await tap('me-privacy')
  await until('Privacy screen', async () => await text('privacy-title') === 'Privacy')
}
const exitPrivacy = async () => {
  await session.back()
  await tap('me-done')
}
try {
  session = await open({host: 'ios', app, storage: 'privacy-story',
    env: {EXACT_AGENT_STORAGE_FRESH: '1'}, timing: 'platform', chrome: 'platform'})
  await site('/a')
  const a = await assertReport(0, '/a', true)
  await tap('trail-tabs')
  await tap('trail-new')
  let mark = reports.length
  await site('/b')
  const b = await assertReport(mark, '/b', true)
  assert.equal(a.cache, b.cache, 'Tabs share a cache before clearing')
  await until('recorded visits', async () => ((await state('readRecents'))?.length ?? 0) >= 2)
  await privacy()
  await tap('privacy-recent')
  const visits = await state('readRecents')
  await tap('privacy-recent-cancel')
  assert.equal(await text('privacy-receipt'), undefined)
  assert.deepEqual(await state('readRecents'), visits)
  await tap('privacy-recent')
  await tap('privacy-recent-clear')
  await until('visits receipt', async () => await text('privacy-receipt') === 'Recent visits cleared')
  mark = reports.length
  await exitPrivacy()
  assert.equal((await assertReport(mark, '/b', true)).cache, b.cache)
  assert.equal((await state('readRecents')).length, 0)
  await privacy()
  await tap('privacy-web')
  await tap('privacy-web-cancel')
  mark = reports.length
  await exitPrivacy()
  assert.equal((await assertReport(mark, '/b', true)).cache, b.cache)
  await privacy()
  await tap('privacy-web')
  await tap('privacy-web-clear')
  await until('website data receipt', async () => await text('privacy-receipt') === 'Browsing data cleared')
  mark = reports.length
  await exitPrivacy()
  const cleanB = await assertReport(mark, '/b', false)
  assert.notEqual(cleanB.cache, b.cache)
  assert.equal((await state('trail')).tabs.length, 2)
  await tap('trail-tabs')
  mark = reports.length
  const [firstTab] = (await state('trail')).tabs
  await tap(`trail-select-${firstTab.id}`)
  assert.equal((await assertReport(mark, '/a', false)).cache, cleanB.cache)
  console.log('PASS: confirmed independently; both tabs kept their URLs and lost cookies, storage and old cache')
} finally {
  try { await session?.close() } finally { fixture.stop(true) }
}
