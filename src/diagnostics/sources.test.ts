import {expect, test} from 'bun:test'
import {cachedNotifyService, observeNotifyConfig} from '../activity/client'
import {sources as identities} from '../me/sources'
import {diagnosticsSources} from './sources'

// Read a signed-out site's normal public config once, then make About and Copy offline.
// The fixture returns the effective service without requiring a key or a signer.
test('About and Copy use the selected site’s last observed service without network', async () => {
  let requests = 0
  const fixture = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      requests++
      expect(new URL(req.url).pathname).toBe('/hm/api/config')
      expect(req.headers.has('authorization')).toBe(false)
      return Response.json({
        registeredAccountUid: 'test-account',
        notifyServiceUrl: 'https://private-user:token@notify.example/private?secret=1',
      })
    },
  })
  const server = `http://127.0.0.1:${fixture.port}`
  const agent = 'https://agent.example'
  try {
    expect((await identities.meCheckServer!([server], undefined as never, undefined as never, undefined as never)).ok).toBe(true)
  } finally {
    fixture.stop(true)
  }
  let copied: unknown
  const native = {available: true, later: async (request: {op: string; text?: string}) => {
    if (request.op === 'appDiagnosticMetadata') return {version: '1.2.3', build: '5'}
    expect(request.op).toBe('copyAppDiagnostics')
    copied = request.text
    return {ok: true}
  }} as never
  const about = (url: string) => diagnosticsSources.meReadAbout!([url, agent, true], undefined as never, undefined as never, native)
  expect((await about(server)).notification).toBe('notify.example')
  expect((await about('https://unknown.example')).notification).toBe('Unavailable')
  expect(await diagnosticsSources.meCopyDiagnostics!([server, agent, 'about-1'], undefined as never, undefined as never, native)).toEqual({ok: true, visit: 'about-1'})
  expect(copied).toContain('Notification server: notify.example')
  expect(copied).not.toMatch(/test-account|private-user|secret|token/)
  expect(requests).toBe(1)
})

test('local observations preserve per-site defaults, changes, and malformed values', () => {
  const site = 'https://seed-notify-cache.example'
  const other = 'https://other-notify-cache.example'
  observeNotifyConfig(site, {})
  expect(cachedNotifyService(site)).toBe('https://hyper.media')
  observeNotifyConfig(other, {notifyServiceHost: 'notify-dev.seed.hyper.media'})
  expect(cachedNotifyService(other)).toBe('https://dev.hyper.media')
  observeNotifyConfig(site, {notifyServiceUrl: 'https://changed.example:8443/notifications'})
  expect(cachedNotifyService(site)).toBe('https://changed.example:8443')
  observeNotifyConfig(site, {notifyServiceUrl: 'file:///not-a-service'})
  expect(cachedNotifyService(site)).toBeNull()
  expect(cachedNotifyService(other)).toBe('https://dev.hyper.media')
})
