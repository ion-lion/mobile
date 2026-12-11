// Run after the focused Exact web test builds target/web-dist (see test-server/README.md).
// Record the real browser Share action at the final navigator.share boundary; no native UI is driven here.
import assert from 'node:assert/strict'
import {mkdirSync} from 'node:fs'
import {resolve, sep} from 'node:path'
import {CID} from 'multiformats/cid'
import {base58btc} from 'multiformats/bases/base58'
import {chromium} from 'playwright-core'
import selected from './test-server/read14-contact-fixtures.json'
import {handle} from './test-server/routes'
import {PORT} from './test-server/ports'

const out = resolve(process.env.READ14_EVIDENCE ?? '.exact/read14-contact')
const dist = resolve('target/web-dist')
assert(await Bun.file(resolve(dist, 'index.html')).exists(), 'Run the focused Exact web test first')
mkdirSync(out, {recursive: true})
const fixture = Bun.serve({hostname: '127.0.0.1', port: PORT, fetch: handle})
const origin = `http://localhost:${PORT}`
const address = `${origin}/hm/${selected.old.contact.id}`
const oldPin = CID.parse(selected.old.version).toString(base58btc)
const pinned = `${address}?%76=${oldPin}&tag=café%2f`
// Serve the already-tested Exact JS bundle, without the dev server rebuilding it for screenshots.
const server = Bun.serve({hostname: '127.0.0.1', port: 0, async fetch(req) {
  const {pathname} = new URL(req.url)
  const path = resolve(dist, pathname === '/' ? 'index.html' : `.${pathname}`)
  const file = Bun.file(path)
  if (!path.startsWith(`${dist}${sep}`) || !await file.exists()) return new Response('Not found', {status: 404})
  return new Response(file)
}})
const app = server.url.origin
const request = async (op: string, body: object) => {
  const res = await fetch(`${origin}/read14-contact/${op}`, {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
  })
  const result = await res.json()
  assert.equal(res.status, 200, JSON.stringify(result))
  if (op === 'assert') console.log('Resource requests:', JSON.stringify(result.reads))
}
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
try {
  browser = await chromium.launch({executablePath: process.env.CHROME ?? chromium.executablePath()})
  const page = await browser.newPage({viewport: {width: 420, height: 900}, serviceWorkers: 'block'})
  page.setDefaultTimeout(8_000)
  // No live Seed gateway may satisfy any assertions.
  await page.route('**/*', (route) => [app, origin, fixture.url.origin].includes(new URL(route.request().url()).origin)
    ? route.continue() : route.abort())
  type Share = {title?: string; text?: string; url?: string}
  await page.addInitScript(() => {
    const shares: Share[] = []
    Object.defineProperty(window, '__contactShares', {value: shares})
    Object.defineProperty(navigator, 'share', {value: async (share: Share) => { shares.push(share) }})
  })
  const control = (id: string) => page.getByTestId(id)
  const screenshot = (name: string) => page.screenshot({path: resolve(out, `${name}.png`), animations: 'disabled'})
  const captured = () => page.evaluate(() => (window as Window & {__contactShares: Share[]}).__contactShares)
  const share = async (testId: string, expected: Share) => {
    const count = (await captured()).length
    await control(testId).click()
    await page.waitForFunction((n) => (window as Window & {__contactShares: Share[]}).__contactShares.length > n, count)
    assert.deepEqual((await captured()).slice(count), [expected])
    console.log(`${testId}: ${JSON.stringify(expected)}`)
  }
  const open = async (url: string) => {
    await control('open-site').click()
    await control('site-url').fill(url)
    await control('site-url-open').click()
  }
  const version = async (expected: string) => {
    await control('contact-version').getByText(expected, {exact: true}).waitFor()
  }

  await request('reset', {faults: ['stale']})
  await page.goto(app)
  await open(pinned)
  await page.getByText('The server did not return the requested contact version.', {exact: true}).waitFor()
  assert.equal(await control('doc-error').innerText(), pinned)
  assert.equal(await control('direct-contact-selected').count(), 0)
  await screenshot('stale-version')
  await share('trail-share', {title: '', text: pinned})
  await control('retry').click()
  await version(selected.old.version)
  await screenshot('historical')
  await share('trail-share', {title: selected.old.contact.name, text: pinned})
  await control('trail-address').click()
  await control('details-address').getByText(pinned, {exact: true}).waitFor()
  await screenshot('historical-details')
  await share('details-share', {title: selected.old.contact.name, text: pinned})
  await page.getByRole('button', {name: 'Done', exact: true}).click()
  await control('trail-back').click()
  await open(address)
  await version(selected.latest.version)
  await screenshot('latest')
  await share('trail-share', {title: selected.latest.contact.name, url: address})
  await request('assert', {pins: [oldPin, oldPin, null]})
  console.log('PASS: failed, retried historical, and latest Share payloads; saved Chromium screenshots to', out)
} finally {
  try {
    await browser?.close()
  } finally {
    fixture.stop(true)
    server.stop(true)
  }
}
