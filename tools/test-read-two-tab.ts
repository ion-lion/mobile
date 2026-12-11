// After `bun exact.mjs web-build`: EXACT2=../exact bun tools/test-read-two-tab.ts
// Two loopback sites expose the same Seed document. Return A's successful Retry only after tab B has painted.
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {chromium} from 'playwright-core'
import {createRead15Fixture, fixtureUid} from './test-server/read15'

const id = `hm://${fixtureUid}/mobile`
const path = `/hm/${fixtureUid}/mobile`
const body = 'READ15 source document on the nondefault site.'
const a = createRead15Fixture(), b = createRead15Fixture('secondary')
const retry = Promise.withResolvers<void>()
const directory = Promise.withResolvers<void>()
let holdDirectory = false
let aReads = 0
const isDoc = (url: URL) => url.pathname === '/api/Resource' && url.searchParams.get('id') === id
const serve = (fetch: (req: Request) => Response | Promise<Response>) => Bun.serve({hostname: '127.0.0.1', port: 0, idleTimeout: 0, fetch})
const siteA = serve(async req => {
  if (isDoc(new URL(req.url))) {
    if (++aReads === 1) return new Response('temporarily unavailable', {status: 503, headers: {'Access-Control-Allow-Origin': '*'}})
    if (aReads === 2) await retry.promise
  }
  if (req.method === 'POST' && new URL(req.url).pathname === '/api/QueryDocuments') {
    const response = await a.handle(req)
    assert.ok(response.ok, 'A fixture rejected the directory read')
    const page = await response.json()
    for (const row of page.documents ?? []) row.metadata.name = `Site A: ${row.metadata.name}`
    if (holdDirectory) await directory.promise
    return Response.json(page, {headers: response.headers})
  }
  return a.handle(req)
})
const siteB = serve(req => b.handle(req))
const port = Number(process.env.APP_PORT || 4984)
const app = `http://127.0.0.1:${port}`
const server = Bun.spawn([process.execPath, resolve(process.env.EXACT2 ?? '../exact', 'host/web/serve.mjs'), process.env.WEB_DIST ?? 'target/web-dist', '--port', String(port), '--loopback'], {stdout:'ignore', stderr:'inherit'})
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
try {
  for (let i=0; i<100; i++) {
    assert.equal(server.exitCode, null, 'Exact server exited')
    if (await fetch(app).then(r => r.ok, () => false)) break
    await Bun.sleep(100)
  }
  browser = await chromium.launch({executablePath: process.env.CHROME ?? chromium.executablePath()})
  const page = await browser.newPage({viewport: {width: 420, height: 900}, serviceWorkers: 'block'})
  page.setDefaultTimeout(8_000)
  const origins = [app, siteA.url.origin, siteB.url.origin]
  await page.route('**/*', route => origins.includes(new URL(route.request().url()).origin) ? route.continue() : route.abort())
  const afterPaint = () => page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  const el = (id: string) => page.getByTestId(id).filter({visible:true})
  const open = async (address: string) => {
    await el('open-site').click()
    await el('site-url').fill(address)
    await el('site-url-open').click()
  }
  await page.goto(app)
  await open(siteA.url.origin + path)
  assert.equal(await el('doc-error').innerText(), siteA.url.origin + path)
  const held = page.waitForRequest(req => req.url().startsWith(siteA.url.origin + '/') && isDoc(new URL(req.url())))
  await el('retry').click()
  await held
  await el('trail-tabs').click()
  await el('trail-new').click()
  await open(siteB.url.origin + path)
  await el("block-0").filter({hasText: `Second site: ${body}`}).waitFor()
  assert.equal(await el('block-0').textContent(), `Second site: ${body}`)
  assert.equal(aReads, 2)
  const delivered = page.waitForResponse(r => r.url().startsWith(siteA.url.origin + '/') && isDoc(new URL(r.url())) && r.ok())
  retry.resolve()
  assert.equal(await (await delivered).finished(), null)
  // Allow rendering after the late response; assert the active pane rather than an off-screen tab.
  await afterPaint()
  assert.equal(await el('block-0').textContent(), `Second site: ${body}`)
  await el('open-directory').click()
  for (const name of ['Open Mobile, Document', 'Open Issue Tracker, Collection', 'Open Clerk, Agent', 'Open CRM, App']) {
    await page.getByRole('button', {name, exact: true}).waitFor()
  }
  await page.getByRole('button', {name: 'Open Clerk, Agent', exact: true}).click()
  await el('block-0').filter({hasText: 'Second site: READ15 agent publication content.'}).waitFor()
  await el('trail-back').click()
  await el('block-0').filter({hasText: `Second site: ${body}`}).waitFor()
  await el('trail-tabs').click()
  await el('trail-select-1').click()
  await el('block-0').filter({hasText: body}).waitFor()
  assert.equal(await el('block-0').textContent(), body)
  // Repeat with the directory loader: identical paths and kinds, visibly different titles.
  const fromDirectory = (url: string) => url === `${siteA.url.origin}/api/QueryDocuments`
  const requested = page.waitForRequest(req => fromDirectory(req.url()) && req.method() === 'POST')
  holdDirectory = true
  await el('open-directory').click()
  await requested
  await el('directory-close').click()
  await el('trail-tabs').click()
  const other = page.locator('[data-testid^="trail-select-"][aria-selected="false"]')
  assert.equal(await other.count(), 1)
  await other.click()
  await el('open-directory').click()
  const clerk = page.getByRole('button', {name: 'Open Clerk, Agent', exact: true})
  await clerk.waitFor()
  const arrived = page.waitForResponse(r => fromDirectory(r.url()) && r.request().method() === 'POST' && r.ok())
  directory.resolve()
  const lateRows = await arrived
  assert.equal(await lateRows.finished(), null)
  assert.ok((await lateRows.json()).documents.some((row: {metadata: {name: string}}) => row.metadata.name === 'Site A: Clerk'))
  await afterPaint()
  await clerk.waitFor()
  assert.equal(await page.getByRole('button', {name: /^Open Site A:/}).count(), 0)
  assert.equal(a.snapshot().writes + b.snapshot().writes, 0)
  console.log('PASS: A failed, A retried, B displayed the same path, late A did not replace B, B showed four directory kinds, Back restored B, tab A restored its own body, and late A directory rows did not replace B’s.')
} finally {
  retry.resolve()
  directory.resolve()
  try { await browser?.close() } finally { siteA.stop(true); siteB.stop(true); server.kill('SIGKILL'); await server.exited }
}
