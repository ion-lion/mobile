// Run from a checkout with Exact installed: bun .tests/activity-overlap.mjs
// Uses a real browser clock: settling a Contract step can wait out the held request.
import {equal, ok} from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {chromium} from 'playwright-core'
import {claimFreeBlock} from '../tools/test-ports.mjs'

const mobile = resolve(import.meta.dirname, '..')
const dist = await mkdtemp(join(tmpdir(), 'mobile-activity-overlap-'))
let claim, server, fixtures, browser
try {
  const ports = await claimFreeBlock()
  claim = ports.claim
  const fixture = `http://127.0.0.1:${ports.base}`
  const env = {...process.env, PORT: String(ports.base), SEED_TEST_SERVER: fixture,
    SEED_AGENTS_MOCK: `http://127.0.0.1:${ports.base + 3}`}
  const run = (...args) => Bun.spawn([process.execPath, ...args], {cwd: mobile, env, stdout: 'inherit', stderr: 'inherit'})
  equal(await run('exact.mjs', 'web-build', '--out', dist).exited, 0, 'web build failed')
  fixtures = run('tools/test-server/index.ts')
  server = Bun.serve({hostname: '127.0.0.1', port: 0, async fetch(req) {
    const path = new URL(req.url).pathname
    const file = Bun.file(dist + path)
    return new Response(path !== '/' && await file.exists() ? file : Bun.file(join(dist, 'index.html')))
  }})
  const post = async (path, data) => {
    const response = await fetch(`${fixture}/activity/${path}`, {method: 'POST', body: data && JSON.stringify(data)})
    ok(response.ok, `${path}: ${response.status}`)
  }
  for (let attempts = 0; ; attempts++) {
    try { await post('reset', {now: Date.now()}); break }
    catch (error) { if (attempts >= 30) throw error; await Bun.sleep(100) }
  }
  browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH})
  const page = await browser.newPage({viewport: {width: 390, height: 844}, reducedMotion: 'reduce'})
  page.setDefaultTimeout(4500)
  const element = (id) => page.getByTestId(id).filter({visible: true}).last()
  const tap = (id) => element(id).click()
  const openInbox = async () => { await tap('trail-identity'); await tap('me-inbox') }

  await page.route('https://hyper.media/hm/api/notify**', (route) => route.abort())
  await page.goto(server.url.origin, {waitUntil: 'domcontentloaded'})
  await tap('trail-identity')
  await tap('me-server')
  await element('me-server-input').fill(fixture)
  await tap('me-server-connect')
  await page.getByText(fixture, {exact: true}).last().waitFor()
  await page.goBack({waitUntil: 'commit'})
  await tap('me-import')
  await element('me-import-text').fill(JSON.stringify({keyB64: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc'}))
  await tap('me-import-save')
  await tap('me-done')
  await tap('start-inbox')
  await element('activity-row-today').waitFor()
  equal(await element('activity-unread-count').innerText(), '2 unread')

  await post('hold-read')
  const first = page.waitForRequest((req) => req.url().startsWith(fixture) && req.postData()?.includes('mark-event-read'))
  await tap('activity-row-today')
  const request = await first
  const sent = performance.now()
  let settled = false
  void request.response().then(() => { settled = true })
  await openInbox()
  await element('activity-unread-yesterday').waitFor()
  const busy = await element('activity-mark-all').isDisabled()
  console.log(`Before second tap: ${Math.round(performance.now() - sent)} ms, response settled=${settled}, busy=${busy}`)
  equal(settled, false, 'the first request must still be pending')
  equal(busy, true, 'Inbox must report the first write as pending')
  await tap('activity-row-yesterday')
  await element('activity-row-yesterday').waitFor({state: 'hidden'})
  equal(settled, false, 'the second row must navigate before the first write completes')
  await post('release-read')

  await openInbox()
  const count = element('activity-unread-count')
  await count.waitFor()
  await count.filter({hasText: 'All caught up'}).waitFor({timeout: 3000}).catch(async () => {
    equal(await count.innerText(), 'All caught up')
  })
  console.log('Both rows marked read after immediate navigation')
} finally {
  await browser?.close()
  server?.stop(true)
  fixtures?.kill()
  claim?.close()
  await rm(dist, {recursive: true, force: true})
}
