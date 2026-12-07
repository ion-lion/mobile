import {afterEach, expect, test} from 'bun:test'
import {decode, encode} from '../../crypto/cbor'
import {MOCK_AGENTS_URL, sources} from '../sources'

const DOC = 'hm://z6MktvG6kqNn52qjFnQNpZp731QrrY5hhKHLNu238b7QzaPK/mobile'
const VERSION = 'bafyreiavqbsdbgi3lba7keyf5xeuvdb4nubkts45k2wq5thynplviug2qm'
const PINNED = `${DOC}?v=${VERSION}`
const NOW = 1_800_000_000_000
const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

function setup() {
  const account = (sources.agentsUseTestKey as any)([], {}).id
  const posted: any[] = []
  const events: any[] = []
  let stream: (event: any, socket: any) => any
  globalThis.fetch = (async (_url: string, init: any) => {
    if (init.exactStream) {
      stream = init.exactStream
      return {}
    }
    const {action} = decode<any>(init.body)
    posted.push(action)
    const value = action._ === 'GetSession'
      ? {session: {title: 'Test', status: 'idle'}, events}
      : {_: 'MessageSessionResponse', sessionId: 's'}
    return new Response(encode(value) as BodyInit)
  }) as any
  return {
    send: (context: string) => (sources.agentsCommand as any)(
      [MOCK_AGENTS_URL, account, 'send', 's', '  My question?  ', context, '', '', NOW], {},
    ),
    reload: () => (sources.agentsSession as any)([MOCK_AGENTS_URL, account, 's', true, NOW], {}),
    live: (initial: any, event: unknown) => {
      ;(sources.agentsSessionStream as any)([MOCK_AGENTS_URL, account, 's', true, NOW, initial], {})
      return stream({type: 'message', data: JSON.stringify({_: 'append', event})}, {})
    },
    posted,
    events,
  }
}

const payload = (kind: string, url: string) => JSON.stringify({kind, url, title: 'private title', body: 'private body'})

function expectSend(action: any, lines: string[]) {
  expect(action._).toBe('MessageSession')
  expect(action.clientMessageId).not.toBe('')
  expect(action.content).toEqual([
    ...(lines.length ? [{type: 'context', lines}] : []),
    {type: 'text', text: 'My question?', clientMessageId: action.clientMessageId},
  ])
}

test('signed contextual send preserves the rendered reference only; ordinary send has no context', async () => {
  const s = setup()
  for (const url of [PINNED, `${PINNED}#3FU6nWde`, `${PINNED}#3FU6nWde[1:8]`]) {
    expect((await s.send(payload('seed', url))).error).toBe('')
    expectSend(s.posted.at(-1), [`Seed page: ${url}`])
  }
  expect((await s.send('')).error).toBe('')
  expectSend(s.posted.at(-1), [])
})

test('web disclosure is origin and path only, including explicit port', async () => {
  const s = setup()
  const url = 'https://user:password@example.com:8443/article?token=private#private-fragment'
  expect((await s.send(payload('web', url))).error).toBe('')
  expectSend(s.posted.at(-1), ['Web page: https://example.com:8443/article'])
})

test('invalid context fails before posting rather than silently sending the question alone', async () => {
  const s = setup()
  for (const input of [
    '{', payload('web', 'file:///tmp/page'), payload('web', 'https://example.com/\npath'),
    payload('seed', DOC), payload('seed', `${PINNED}&l`), payload('seed', `${PINNED}&token=private`),
    payload('seed', `${PINNED}#3FU6nWde[8:1]`), payload('seed', `${PINNED}#3FU6nWde+`),
    payload('web', `https://example.com/${'a'.repeat(2048)}`),
  ]) expect((await s.send(input)).error).toContain('Remove it')
  expect(s.posted).toEqual([])
})

test('message Info is reconstructed on initial load and socket append, not from local draft state', async () => {
  const s = setup()
  const durable = (seq: number, contextLines?: string[]) => ({
    id: `e${seq}`,
    seq,
    createdAt: NOW + seq,
    event: {
      type: 'message',
      role: 'user',
      content: 'Model-facing message',
      rawMarkdown: 'Question',
      contextLines,
    },
  })
  const url = `${PINNED}#3FU6nWde[1:8]`
  s.events.push(durable(1, [`Seed page: ${url}`]), durable(2), durable(3, ['## Current window', 'Title: Desktop']))
  const loaded = await s.reload()
  expect(loaded.rows.map(({id, text, pageContext}: any) => [id, text, pageContext])).toEqual([
    ['e1', 'Question', url], ['e2', 'Question', ''], ['e3', 'Question', ''], ['e3-context', '', ''],
  ])
  expect(loaded.rows.at(-1).title).toBe('Message context')
  const live = s.live(loaded, durable(4, ['Web page: https://example.com/article']))
  expect(live.rows.at(-1)).toMatchObject({id: 'e4', mine: true, text: 'Question', pageContext: 'https://example.com/article'})
})
