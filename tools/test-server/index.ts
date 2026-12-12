// Combined Exact test server (lead-owned). Exact runs ONE server per app (app.json commands.server) and sends a test's
// `request` steps to the first loopback origin in app.ts (TEST_SERVER, http://127.0.0.1:4790 by default). This process:
// - starts the agents mock on its own port (AGENTS_MOCK, 3068 by default) and forwards /dev/* to it;
// - mounts package mocks (`handle(req)` → Response | null) on 4790 by path prefix (/activity/, /vault/);
// - acts as a Seed "server" for tests that point the app at http://127.0.0.1:4790: /hm/api/config is the activity
//   mock's config, and every other /hm/* and /api/* GET is proxied read-only to https://hyper.media.
import {Worker} from 'node:worker_threads'
import {MOCK_AGENTS_URL} from '../mock-agents/settings'
import {PORT} from './ports'
import {handle, startRead15} from './routes'

const server = Bun.serve({
  port: PORT,
  hostname: '127.0.0.1',
  fetch: handle,
})
// If another run holds the agents mock's port, keep serving this one (agents tests will then fail
// loudly against the wrong mock rather than every other package's tests failing to start).
try {
  await import('../mock-agents/server')
  const alternate = new Worker(new URL('../mock-agents/server.ts', import.meta.url), {workerData: {alternate: true}})
  alternate.on('error', (e) => console.error(`alternate agents mock not started: ${e}`))
} catch (e) {
  console.error(`agents mock not started: ${e}`)
}
// The READ15 fixtures listen from the start, so a test may open a fixture address as its first step.
try {
  startRead15()
} catch (e) {
  console.error(`READ15 fixtures not started: ${e}`)
}
console.log(`Combined test server on http://127.0.0.1:${server.port} (+ agents mock on ${MOCK_AGENTS_URL})`)
