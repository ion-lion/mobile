// From the app checkout: bun tools/test-reader-long-text.ts web|ios [--sim <leased iPhone simulator UDID>]
// Gabo's report (2026-12-11): a long unbroken word, link, code line or table cell widened the whole iOS reader, so
// every paragraph ran off the right edge. Opens tools/test-server's long-text fixture and checks that each block stays
// within the viewport and that the reader cannot scroll sideways (spilled ink gives its scroller a horizontal range).
// Contract tests read text, not geometry, so this drives `exact agent`. Run it under the fixture ports' lock
// (on Clipper: ionwork.py clipper-run <slot> -- …); LONG_TEXT_SHOT=<png> also saves a screenshot.
import assert from 'node:assert/strict'
import {$} from 'bun'
import {readerFixtureSite} from './test-server/read-fixture'
import {handle} from './test-server/routes'
import {PORT} from './test-server/ports'

const [platform = 'web', ...rest] = process.argv.slice(2)
assert(platform === 'web' || platform === 'ios', 'Pass web or ios')
const blocks = ['block-0', 'block-1', 'block-2', 'block-3', 'block-4', 'block-5']
// A new store per run: native hosts keep a named store, and --reset-storage would also stop this fixture server.
const shot = process.env.LONG_TEXT_SHOT
const server = Bun.serve({port: PORT, hostname: '127.0.0.1', fetch: handle})
try {
  const ops = [
    'clock settle',
    'fail fetch https:',
    'type app /me/server',
    'clock settle',
    `type me-server-input http://localhost:${PORT}`,
    'tap me-server-connect',
    'clock data',
    'back',
    'clock settle',
    'tap open-site',
    'clock settle',
    `type site-url hm://${readerFixtureSite}/long-text`,
    'tap site-url-open',
    'clock settle',
    'clock data',
    'clock settle',
    ...(shot ? [`screenshot ${shot}`] : []),
    'tree',
    ...blocks.map((b) => `layout ${b}`),
  ]
  const run = await $`bun exact.mjs agent ${platform} ${rest} --storage long-text-${Date.now()} --json ${ops}`.nothrow().quiet()
  const out = run.stdout.toString()
  if (process.env.LONG_TEXT_DEBUG) console.log(out, run.stderr.toString())
  const replies = out.trim().split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l))
  // A failed build or op drives nothing: that is a failure, not a page that fits.
  assert.equal(run.exitCode, 0, `exact agent failed (exit ${run.exitCode}):\n${run.stderr.toString().slice(-2000)}`)
  const layouts = replies.slice(-blocks.length)
  assert.equal(layouts.filter((r) => r.node).length, blocks.length, 'Every block must report its layout')
  const failures: string[] = []
  for (const [i, r] of layouts.entries()) {
    assert(r.node, `${blocks[i]} has no layout: ${JSON.stringify(r).slice(0, 400)}`)
    const box = r.node.space.viewport
    // A block's box always fits; its ink spilling out shows as a horizontal scroll range on the reader's scroller.
    const wide = (r.node.scroll ?? []).filter((s: {rx: number}) => s.rx > 1)
    console.log(blocks[i], 'box', box, 'scrollers', JSON.stringify(r.node.scroll), 'viewport', r.viewport.w)
    if (box.x + box.w > r.viewport.w + 1) failures.push(`${blocks[i]} reaches x=${box.x + box.w} past the ${r.viewport.w}-point viewport`)
    if (wide.length) failures.push(`${blocks[i]} sits in a scroller that scrolls ${wide.map((s: {rx: number}) => s.rx).join(', ')} points sideways`)
  }
  assert.deepEqual(failures, [], failures.join('\n'))
  console.log('Every block fits the viewport')
} finally {
  server.stop(true)
}
