import {afterEach, expect, test} from 'bun:test'
import {decode, encode} from '../../crypto/cbor'
import {accessRole, sessionLink, sessionMetadata} from '../session-management'
import {MOCK_AGENTS_URL, sources} from '../sources'

const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })

function fixture(answer: (action: any) => unknown) {
  const account = (sources.agentsUseTestKey as any)([], {}).id
  const actions: any[] = []
  globalThis.fetch = (async (url, init) => {
    expect(String(url)).toStartWith(`${MOCK_AGENTS_URL}/`)
    const {action} = decode<any>(init!.body as Uint8Array)
    actions.push(action)
    return new Response(encode(answer(action)) as BodyInit)
  }) as typeof fetch
  return {actions, call: (method: keyof typeof sources, ...args: unknown[]) =>
    (sources[method] as any)([MOCK_AGENTS_URL, account, ...args], {})}
}

test('roles only apply to the returned owning agent; missing is not generally owner', () => {
  for (const role of ['owner', 'writer', 'chatter', 'reader'])
    expect(accessRole({id: 'actual', account: 'other', accessRole: role}, 'actual', 'me')).toBe(role)
  expect(accessRole({id: 'actual', account: 'me'}, 'actual', 'me')).toBe('owner')
  expect(accessRole({id: 'actual', account: 'other'}, 'actual', 'me')).toBe('')
  expect(accessRole({id: 'route', accessRole: 'owner'}, 'actual', 'me')).toBe('')
  expect(accessRole({id: 'actual', account: 'me', accessRole: 'future'}, 'actual', 'me')).toBe('')
  expect(accessRole(undefined, 'actual', 'me')).toBe('')
})

test('metadata prefers explicit session overrides and omits unknown values', () => {
  const agent = {model: 'mock-base', thoroughness: 'quick'}
  expect(sessionMetadata({}, agent)).toBe('mock-base · Quick')
  expect(sessionMetadata({modelOverride: {model: 'mock-alt'}, thoroughness: 'deep'}, agent)).toBe('mock-alt · Deep')
  expect(sessionMetadata({}, {})).toBe('')
})

test('desktop-compatible addresses distinguish legacy servers, encode ids, exclude credentials and query secrets', () => {
  const link = (base: string, agent = 'legacy/agent') => sessionLink(base, agent, 'test/1', 'https://gateway.invalid')
  expect(link('https://a.invalid/hm/api/agents?token=fixture')).toBe('https://gateway.invalid/hm/agents/session/test%2F1?server=https%3A%2F%2Fa.invalid%2Fhm%2Fapi%2Fagents&agent=legacy%2Fagent')
  expect(link('https://a.invalid')).not.toBe(link('https://b.invalid'))
  expect(link('https://a.invalid', 'hm://fixture/a%20b')).toBe('https://gateway.invalid/hm/fixture/a%20b/:session/test%2F1')
  expect(link('https://user:pass@a.invalid')).toBe('')
})

test('fresh prompt reads preserve bytes, bind replies to the visit, and never substitute the base prompt', async () => {
  const session = {id: 'session', agentId: 'actual'}
  let reply: any = {session, systemPromptMarkdown: '  **Fixture**\n\n- A\n'}
  const {actions, call} = fixture(() => reply)
  const read = (scope: string) => call('agentsCurrentPrompt', 'session', 'actual', scope, 100)
  expect(await read('first')).toEqual({scope: 'first', text: reply.systemPromptMarkdown, error: ''})
  reply.systemPromptMarkdown = ''
  expect(await read('second')).toEqual({scope: 'second', text: '', error: ''})
  reply = {session, systemPrompt: 'wrong field'}
  expect((await read('third')).error).not.toBe('')
  reply = {session: {...session, agentId: 'another'}, systemPromptMarkdown: 'Wrong session'}
  expect((await read('fourth')).text).toBe('')
  reply = {_: 'Error', message: 'Forbidden: private fixture details'}
  expect(await read('fifth')).toEqual({scope: 'fifth', text: '', error: 'Permission denied.'})
  expect(actions.every(a => a._ === 'GetSession' && a.sessionId === 'session' && a.limit === 1)).toBe(true)
  expect(actions.length).toBe(5)
})

test('management requires a matching affirmative reply; never navigate on an unrelated success', async () => {
  let reply: any = {_: 'UpdateSessionResponse', session: {id: 's', agentId: 'actual', title: 'New'}}
  const {actions, call} = fixture(() => reply)
  const manage = (command: string, title = '') => call('agentsManageSession', 's', 'actual', 'visit', command, title, 200)
  expect((await manage('rename', ' New ')).error).toBe('')
  expect(actions[0]).toEqual({_: 'UpdateSession', sessionId: 's', title: 'New', ts: 200})
  reply = {_: 'DeleteSessionResponse', sessionId: 's', agentId: 'other'}
  expect((await manage('delete')).error).not.toBe('')
  reply.agentId = 'actual'
  expect(await manage('delete')).toEqual({scope: 'visit', command: 'delete', agentId: 'actual', error: ''})
  expect(actions[2]).toEqual({_: 'DeleteSession', sessionId: 's', ts: 200})
})
