import {expect, test} from 'bun:test'
import {appendAgentEvent, buildAgentSessionUrl, parseAgentSessionUrl, resolveAgentSessionUrl} from '../event-links'

const server = 'https://agentic.seed.hyper.media'
const uid = 'z6MkuBbsB1HbSNXLvJCRCrPhimY6g7tzhr4qvcYKPuSZzhno'
const agent = `hm://${uid}/work/my%20agent`
const mounted = `https://hyper.media/hm/${uid}/work/my%20agent/:session/session%2F1`
const legacy = 'https://hyper.media/hm/agents/session/draft%2F42?server=https%3A%2F%2Fagentic.seed.hyper.media&agent=test%20%2B%23%3F'

// Literal desktop fixtures, not only a round trip between the two halves of the mobile codec.
test('copies the desktop mounted document URL with a single encoded persisted event ID', () => {
  expect(buildAgentSessionUrl(server, agent, 'session/1')).toBe(mounted)
  const link = appendAgentEvent(mounted, 'e/%20 +#é')
  expect(link).toBe(`${mounted}#event=e%2F%2520%20%2B%23%C3%A9`)
  expect(parseAgentSessionUrl(link)).toEqual({agentId: agent, sessionId: 'session/1', server: '', targetEvent: 'e/%20 +#é'})
})

test('legacy desktop URLs carry server and opaque agent/session identifiers', () => {
  expect(buildAgentSessionUrl(server, 'test +#?', 'draft/42')).toBe(legacy)
  expect(parseAgentSessionUrl(`${legacy}#event=durable%2B7`)).toEqual({
    agentId: 'test +#?', sessionId: 'draft/42', server, targetEvent: 'durable+7',
  })
  expect(parseAgentSessionUrl(legacy)?.targetEvent).toBe('')
  expect(parseAgentSessionUrl(mounted)?.targetEvent).toBe('')
})

test('native hm:// delivery and the host’s path/query/hash projection preserve the same target', () => {
  const fragment = '#event=m%252F1'
  const webUrl = new URL(mounted + fragment)
  const nativeUrl = `${agent}/:session/session%2F1${fragment}`
  expect(parseAgentSessionUrl(nativeUrl)).toEqual(parseAgentSessionUrl(mounted + fragment))
  expect(parseAgentSessionUrl(webUrl.pathname + webUrl.search + webUrl.hash)).toEqual(parseAgentSessionUrl(webUrl.href))
  expect(parseAgentSessionUrl(legacy.slice('https://hyper.media'.length))).toEqual(parseAgentSessionUrl(legacy))
  expect(parseAgentSessionUrl(webUrl.href)?.targetEvent).toBe('m%2F1')
})

test('resolves only against the configured server, never the server advertised by a pasted link', () => {
  const equivalent = legacy.replace(encodeURIComponent(server), encodeURIComponent(`${server.toUpperCase()}:443/`))
  expect(resolveAgentSessionUrl(`${equivalent}#event=x`, server)).toEqual({
    agentId: 'test +#?', sessionId: 'draft/42', targetEvent: 'x', error: '',
  })
  for (const other of ['https://other.example', `${server}/other-instance`, `http://${new URL(server).host}`]) {
    const input = legacy.replace(encodeURIComponent(server), encodeURIComponent(other))
    const reply = resolveAgentSessionUrl(input, server)
    expect(reply).toEqual({agentId: '', sessionId: '', targetEvent: '', error: 'This conversation belongs to a different agent server.'})
  }
  expect(resolveAgentSessionUrl(`${mounted}#event=x`, 'https://already-configured.test')).toEqual({
    agentId: agent, sessionId: 'session/1', targetEvent: 'x', error: '',
  })
})

test('rejects missing/ambiguous routes, malformed escapes and pasted server overrides', () => {
  for (const input of [
    `/hm/${uid}/work#event=abc`, `hm://${uid}/:session/id`, `hm://${uid}/x/../y/:session/id`,
    `hm://${uid}/x/:session/%2E%2E`, `${mounted}/extra`, `//hyper.media${new URL(mounted).pathname}`,
    `${mounted}?server=${encodeURIComponent(server)}#event=x`,
    `${legacy}&server=${encodeURIComponent(server)}`, legacy.split('&agent=')[0]!,
    legacy.replace(encodeURIComponent(server), encodeURIComponent('https://@agentic.seed.hyper.media')),
    legacy.replace('test%20', 'test%C0'), `${mounted}#event=`, `${mounted}#event=%ZZ`, `${mounted}#not-an-event`,
    mounted.replace('session%2F1', '%00'), mounted.replace('session%2F1', '%'),
    mounted.replace('https://', 'javascript:'), mounted.replace('https://', 'https://user@'),
  ]) {
    expect(parseAgentSessionUrl(input)).toBeNull()
  }
})

test('does not emit a share link without a valid session URL and persisted ID', () => {
  expect(buildAgentSessionUrl(server, '', 'sid')).toBe('')
  expect(buildAgentSessionUrl(server, `hm://${uid}`, 'sid')).toBe('')
  expect(buildAgentSessionUrl(server, agent, '')).toBe('')
  expect(buildAgentSessionUrl('https://[invalid', 'legacy-id', 'sid')).toBe('')
  expect(appendAgentEvent('', 'event')).toBe('')
  expect(appendAgentEvent(mounted, '')).toBe('')
  expect(appendAgentEvent(mounted, '\ud800')).toBe('')
  expect(appendAgentEvent(`${mounted}#event=old`, 'new')).toBe('')
})
