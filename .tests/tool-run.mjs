// Run after `./dev exact.mjs web-build`: `./dev .tests/tool-run.mjs [screenshot.png]`.
// Standalone Exact web walkthrough; no stories runner, hosted service or simulator.
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {handleToolRunFixture, toolRunFixtureUrls} from '../tools/test-server/tool-run-fixture.ts'

const app = resolve(import.meta.dirname, '..')
const exact = process.env.EXACT2 ? resolve(process.env.EXACT2) : resolve(app, '../exact')
process.env.EXACT_APP_DIR = app
const {open, textOf} = await import(resolve(exact, 'scripts/agent.mjs'))
const fixture = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(req) {
    const response = (req.method !== 'OPTIONS' && await handleToolRunFixture(req, new URL(req.url))) ||
      new Response(null, {status: req.method === 'OPTIONS' ? 204 : 404})
    response.headers.set('Access-Control-Allow-Origin', '*')
    response.headers.set('Access-Control-Allow-Headers', 'Content-Type, Accept')
    response.headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    return response
  },
})
const origin = fixture.url.origin
const control = async (op, body) => {
  const response = await fetch(`${origin}/tool-run-fixture/${op}`, {method: 'POST', body: JSON.stringify(body)})
  assert.ok(response.ok, await response.text())
}
let session
try {
  await control('reset', {})
  session = await open({
    host: 'web', app, webDist: resolve(app, 'target/web-dist'), url: toolRunFixtureUrls(origin).hello,
    epoch: '2026-01-01T12:00:00Z', failFetch: 'https:', storage: 'tool-run-walkthrough',
    env: {EXACT_AGENT_STORAGE_FRESH: '1', EXACT_AGENT_EPHEMERAL_PORT: '1'},
  })
  const settle = async () => {
    await session.clock('settle')
    await session.clock('data')
  }
  const text = async (id) => {
    const {nodes} = await session.tree()
    return textOf(nodes, await session.find(id, true, true, nodes))
  }
  await settle()
  assert.equal(await text('tool-run-heading'), 'Run')
  await control('assert', {actions: [], resources: ['app', 'hello']})
  await session.tap('trail-identity')
  await settle()
  await session.tap('me-import')
  await settle()
  await session.type('me-import-text', JSON.stringify({keyB64: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc'}))
  await settle()
  await session.tap('me-import-save')
  await settle()
  await session.tap('tab-read')
  await settle()
  await control('assert', {actions: []})
  await session.tap('tool-run')
  await settle()
  assert.equal(await text('tool-result'), 'Succeeded · 7 ms')
  assert.equal(await text('tool-output'), '"Hello from the fixture"')
  await control('assert', {actions: ['GetAppRun', 'CallAppTool']})
  await session.tap('tool-definition')
  await settle()
  if (process.argv[2]) await session.screenshot(resolve(process.argv[2]))
  console.log('PASS: the published tool sent one signed call only after Run; result and definition are visible.')
} finally {
  try {
    await session?.close()
  } finally {
    fixture.stop(true)
  }
}
