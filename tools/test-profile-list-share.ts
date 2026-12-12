// First build the web bundle with ./dev tools/test-ports.mjs web profile-lists.test.contract.
// Record the actual Share request at navigator.share, without opening the OS picker.
import assert from 'node:assert/strict'
import {resolve, sep} from 'node:path'
import {chromium} from 'playwright-core'
import {handle} from './test-server/routes'

const dist = resolve('target/web-dist')
assert(await Bun.file(resolve(dist, 'index.html')).exists(), 'Run the focused web Contract first')
const fixture = Bun.serve({hostname: '127.0.0.1', port: 0, fetch: handle})
const configured = fixture.url.origin
const supplied = `http://localhost:${fixture.port}`
const server = Bun.serve({hostname: '127.0.0.1', port: 0, async fetch(req) {
  const {pathname} = new URL(req.url)
  const path = resolve(dist, pathname === '/' ? 'index.html' : `.${pathname}`)
  const file = Bun.file(path)
  if (!path.startsWith(`${dist}${sep}`) || !await file.exists()) return new Response('Not found', {status: 404})
  return new Response(file)
}})
const app = server.url.origin
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
try {
  browser = await chromium.launch({executablePath: process.env.CHROME})
  const page = await browser.newPage({viewport: {width: 420, height: 900}, serviceWorkers: 'block'})
  page.setDefaultTimeout(10_000)
  await page.route('**/*', (route) => [app, supplied, configured].includes(new URL(route.request().url()).origin)
    ? route.continue() : route.abort())
  type Share = {title?: string; text?: string; url?: string}
  await page.addInitScript(() => {
    const shares: Share[] = []
    Object.defineProperty(window, '__shares', {value: shares})
    Object.defineProperty(navigator, 'share', {value: async (data: Share) => { shares.push(data) }})
  })
  const control = (id: string) => page.getByTestId(id)
  await page.goto(app)
  await control('trail-identity').click()
  await control('me-server').click()
  await control('me-server-input').fill(configured)
  await control('me-server-connect').click()
  await control('me-saved-0-host').waitFor()
  assert.equal(await control('me-saved-0-host').innerText(), new URL(configured).host)
  await page.goBack()
  await control('me-done').click()
  await control('open-site').click()
  await control('site-url').fill(`${supplied}/hm/z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53/profile-list-link`)
  await control('site-url-open').click()
  await control('block-button-0').click()
  await page.getByText('Robin Fixture', {exact: true}).waitFor()
  await control('author-tab-following').click()
  await page.getByText('Ada Fixture', {exact: true}).waitFor()
  await control('profile-share').click()
  await page.waitForFunction(() => (window as Window & {__shares: Share[]}).__shares.length > 0)
  assert.deepEqual(await page.evaluate(() => (window as Window & {__shares: Share[]}).__shares), [{
    title: 'List Fixture · Following',
    url: `${supplied}/hm/z6MktvG6kqNn52qjFnQNpZp731QrrY5hhKHLNu238b7QzaPK/:following`,
  }])
  console.log('PASS: Profile Share sent Following at the inherited gateway')
} finally {
  try {
    await browser?.close()
  } finally {
    fixture.stop(true)
    server.stop(true)
  }
}
