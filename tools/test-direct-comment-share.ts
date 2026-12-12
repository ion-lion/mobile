// Run after tools/test-ports.mjs web builds target/web-dist. Use that same fixture base as PORT:
// PORT=4960 ./dev tools/test-direct-comment-share.ts
// Exact runs in browser mode, not agent mode. Only the final OS Share API is replaced by a recorder.
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {chromium} from 'playwright-core'
import fixtures from './test-server/read15-fixtures.json'
import {PORT, READ15_PORTS} from './test-server/ports'
import {read15, read15Secondary, startRead15Fixtures} from './test-server/read15'

const origin = (port: number) => `http://127.0.0.1:${port}`
const [configured, supplied] = READ15_PORTS.map(origin)
const app = origin(PORT + 4)
const root = `${supplied}/hm/${fixtures.uid}/z6ABmKhdwALusN?%76=%62afyreibaioatetxhyzrrjvhfln4f7ryzksfug3kz7xmhdfnxfugepadvoq`
const reply = `${supplied}/hm/${fixtures.uid}/z6ABmTkV6Yx2pH?%76=%62afyreibdz7edxvixu4ilkrtcy6zdjux3mvtxxo4dcvvb4tcmn6tmugw6ry&label=café%20雪`
const exactServe = resolve(process.env.EXACT2 ?? '../exact', 'host/web/serve.mjs')
const listeners = startRead15Fixtures()
// Start the actual server process so stopping it cannot orphan the CLI wrapper's child.
const server = Bun.spawn([process.execPath, exactServe, 'target/web-dist', '--port', String(PORT + 4), '--loopback'],
  {stdout: 'inherit', stderr: 'inherit', env: {
    ...process.env, EXACT_APP_DIR: process.cwd(), SEED_TEST_SERVER: origin(PORT), SEED_AGENTS_MOCK: origin(PORT + 3),
  }})
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
try {
  await Promise.race([
    server.exited.then((status) => { throw new Error(`Exact serve exited (${status})`) }),
    (async () => {
      for (let attempt = 0; attempt < 100; attempt++) {
        if (await fetch(app, {signal: AbortSignal.timeout(500)}).then((r) => r.ok, () => false)) return
        await Bun.sleep(100)
      }
      throw new Error(`Exact did not serve ${app}`)
    })(),
  ])
  browser = await chromium.launch({executablePath: process.env.CHROME ?? chromium.executablePath()})
  const page = await browser.newPage({viewport: {width: 420, height: 900}, serviceWorkers: 'block'})
  page.setDefaultTimeout(8_000)
  await page.route('**/*', (route) => [app, configured, supplied].includes(new URL(route.request().url()).origin)
    ? route.continue() : route.abort())
  type ShareData = {title?: string; text?: string; url?: string}
  await page.addInitScript(() => {
    const shares: ShareData[] = []
    Object.defineProperty(window, '__shareRequests', {value: shares})
    Object.defineProperty(navigator, 'share', {value: async (data: ShareData) => { shares.push(data) }})
  })
  const control = (id: string) => page.getByTestId(id)
  const shares = () => page.evaluate(() => (window as Window & {__shareRequests: ShareData[]}).__shareRequests)
  const expectShare = async (testId: string, expected: ShareData) => {
    const count = (await shares()).length
    await control(testId).click()
    await page.waitForFunction((n) => (window as Window & {__shareRequests: ShareData[]}).__shareRequests.length > n, count)
    const issued = (await shares()).slice(count)
    assert.deepEqual(issued, [expected], testId)
    const field = expected.text !== undefined ? 'text' : 'url'
    assert.deepEqual(Buffer.from(issued[0]![field]!, 'utf8'), Buffer.from(expected[field]!, 'utf8'), `${testId} UTF-8`)
    console.log(`${expected.title} ${testId}: exact ${field}, ${Buffer.byteLength(expected[field]!, 'utf8')} UTF-8 bytes`)
  }
  // Keep the browser's default server. The supplied loopback gateway must work without it.
  await page.goto(app)
  for (const {url, title, body, field} of [
    {url: root, title: 'Comment', body: fixtures.directComments.items[1]!.text, field: 'url'},
    {url: reply, title: 'Reply', body: fixtures.directComments.items[3]!.text, field: 'text'},
  ]) {
    await control('open-site').click()
    await control('site-url').fill(url)
    await control('site-url-open').click()
    await control('direct-comment-selected').filter({hasText: body}).waitFor()
    const expected = {title, [field]: url}
    await expectShare('trail-share', expected)
    await control('trail-address').click()
    await expectShare('details-share', expected)
    await page.getByRole('button', {name: 'Done', exact: true}).click()
    await control('trail-back').click()
  }
  assert.equal(read15Secondary.snapshot().writes + read15.snapshot().writes, 0)
  assert.equal((await shares()).length, 4)
} finally {
  try {
    await browser?.close()
  } finally {
    for (const listener of listeners) listener.stop(true)
    // This is a disposable static server; don't wait for pooled keep-alive sockets to drain.
    server.kill('SIGKILL')
    await server.exited
  }
}
