import {afterEach, expect, mock, test} from 'bun:test'
import {decode, encode} from '../../crypto/cbor'
import {keyPairFromPrivateKey, principalFromString, verify} from '../../crypto/primitives'
import {saveKey} from '../../identity'
import {emptyToolCalls, loadToolCalls} from '../tool-calls'

const NOW = 1_800_000_000_000
const key = keyPairFromPrivateKey(new Uint8Array(32).fill(17))
const caller = keyPairFromPrivateKey(new Uint8Array(32).fill(18)).accountId
const appId = `hm://${caller}/weather`
const toolId = `${appId}/forecast`
const parentHref = 'https://publication.test/weather/forecast'
const server = 'https://runtime.test/hm/api/agents'
const id = 'ae46bdb6-ad61-4c63-be18-3f8ad97421ff'
const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
})

function opts(callId = '') {
  const secrets = new Map<string, string>()
  const store = {get: secrets.get.bind(secrets), set: secrets.set.bind(secrets)}
  saveKey(store, key, 'Reader', NOW)
  return {store, account: key.accountId, server, toolId, callId, now: NOW, parentHref}
}

function record(fields: Record<string, unknown> = {}) {
  return {id, appId, toolId, caller, createdAt: NOW - 120_000, input: {city: 'Lisbon'}, ...fields}
}

function cbor(value: unknown, status = 200) {
  return new Response(encode(value) as BodyInit, {status, headers: {'Content-Type': 'application/cbor'}})
}

function replyWith(reply: () => Response) {
  const fetch = mock(async (_url: string, _init?: RequestInit) => reply())
  globalThis.fetch = fetch as unknown as typeof globalThis.fetch
  return fetch
}

function expectSignedRequest(
  fetch: ReturnType<typeof replyWith>,
  action: Record<string, unknown>,
  endpoint = `${server}/message`,
) {
  expect(fetch.mock.calls).toHaveLength(1)
  const [url, init] = fetch.mock.calls[0]!
  expect(url).toBe(endpoint)
  expect(init).toMatchObject({
    method: 'POST',
    redirect: 'error',
    headers: {'Content-Type': 'application/cbor', Accept: 'application/cbor'},
  })
  const envelope = decode<{
    type: string
    protocol: number
    account: Uint8Array
    signer: Uint8Array
    sig: Uint8Array
    action: Record<string, unknown>
  }>(init!.body as Uint8Array)
  const principal = principalFromString(key.accountId)
  expect(envelope).toMatchObject({
    type: 'AgentsAction', protocol: 3, account: principal, signer: principal, action: {...action, ts: NOW},
  })
  expect(envelope.action).toEqual({...action, ts: NOW})
  expect(verify(key.publicKey, encode({...envelope, sig: new Uint8Array(64)}), envelope.sig)).toBe(true)
}

test('requests 51 records, returns the newest 50, and scopes row links to the publication', async () => {
  const calls = Array.from({length: 51}, (_, i) => record({id: `call-${i}`, createdAt: NOW - i}))
  calls[0] = record({id: 'a/b ?#%', createdAt: NOW, input: {text: 'x'.repeat(200)}, error: ''})
  const fetch = replyWith(() => cbor({_: 'ListAppToolCallsResponse', calls}))
  const result = await loadToolCalls(opts())
  expectSignedRequest(fetch, {_: 'ListAppToolCalls', toolId, limit: 51})
  expect(result).toMatchObject({error: '', limited: true, detail: emptyToolCalls().detail})
  expect(result.rows.map((row) => row.id)).toEqual(calls.slice(0, 50).map((call) => call.id))
  expect(result.rows[0]).toEqual({
    id: 'a/b ?#%',
    href: `${parentHref}/:call/a%2Fb%20%3F%23%25`,
    status: 'Failed',
    preview: `{"text":"${'x'.repeat(150)}…`,
    date: new Date(NOW).toLocaleTimeString('en-US', {hour: 'numeric', minute: '2-digit'}),
  })
  expect(result.rows[1]).toMatchObject({status: 'Succeeded', preview: '{"city":"Lisbon"}'})
})

test('does not mark exactly 50 calls limited and accepts empty history', async () => {
  const fetch = replyWith(() => cbor({_: 'ListAppToolCallsResponse', calls: []}))
  expect(await loadToolCalls(opts())).toEqual(emptyToolCalls())
  const calls = Array.from({length: 50}, (_, i) => record({id: `call-${i}`, createdAt: NOW - i}))
  fetch.mockImplementation(async () => cbor({_: 'ListAppToolCallsResponse', calls}))
  expect(await loadToolCalls(opts())).toMatchObject({error: '', limited: false})
})

test('reads detail directly by id, with the recorded version and caller independent of the signer', async () => {
  const version = 'bafy-first.bafy-second'
  const fetch = replyWith(() => cbor({_: 'AppToolCallResponse', call: record({
    toolVersion: version, durationMs: 0, output: '',
  })}))
  const result = await loadToolCalls({...opts(id), server: 'https://runtime.test', parentHref: `${parentHref}?lang=es`})
  expectSignedRequest(fetch, {_: 'GetAppToolCall', callId: id}, 'https://runtime.test/api/message')
  expect(result).toEqual({
    ...emptyToolCalls(),
    detail: {
      status: 'Succeeded',
      when: new Date(NOW - 120_000).toLocaleString(),
      duration: '0 ms',
      version,
      versionHref: `${parentHref}?lang=es&v=${version}`,
      caller: 'Account',
      callerHref: `/a/${caller}`,
      input: '{\n  "city": "Lisbon"\n}',
      result: '""',
      resultTitle: 'Result',
    },
  })
})

test('links recorded trigger and agent origins, falling back to the signed caller', async () => {
  const documentId = `${appId}/schedule`
  for (const kind of ['trigger', 'agent']) {
    replyWith(() => cbor({_: 'AppToolCallResponse', call: record({origin: {kind, documentId}})}))
    expect((await loadToolCalls(opts(id))).detail).toMatchObject({
      caller: kind === 'trigger' ? 'Trigger' : 'Agent', callerHref: `/d/${encodeURIComponent(documentId)}`,
    })
  }
  for (const origin of [{kind: 'trigger', documentId: 'https://example.com/'}, {kind: 'page', documentId},
    {kind: 'agent', documentId: `${documentId}/:call/some-other-run`}]) {
    replyWith(() => cbor({_: 'AppToolCallResponse', call: record({origin})}))
    expect((await loadToolCalls(opts(id))).detail).toMatchObject({caller: 'Account', callerHref: `/a/${caller}`})
  }
})

test('distinguishes missing values, null, false, empty containers and an empty recorded error', async () => {
  const values = [undefined, null, false, 0, '', [], {}]
  for (const [i, value] of values.entries()) {
    const call = record(value === undefined ? {} : {input: value, output: value})
    if (i === 0) Reflect.deleteProperty(call, 'input')
    replyWith(() => cbor({_: 'AppToolCallResponse', call}))
    const expected = value === undefined ? '' : JSON.stringify(value)
    expect((await loadToolCalls(opts(id))).detail).toMatchObject({
      input: expected, result: expected, resultTitle: 'Result', duration: '', version: '', versionHref: '',
    })
  }
  replyWith(() => cbor({_: 'AppToolCallResponse', call: record({error: '', caller: 'not a principal'})}))
  expect((await loadToolCalls(opts(id))).detail).toMatchObject({
    status: 'Failed', result: '""', resultTitle: 'Error', callerHref: '',
  })
})

test('renders nested payload as inert text and never prints file or raw CBOR bytes', async () => {
  const input = {file: {name: 'report.csv', mimeType: 'text/csv', size: 14, data: 'BASE64_SECRET'}}
  const output = [
    {name: 'report.csv', mimeType: 'text/csv', size: 14},
    {name: 'old.txt', mimeType: 'text/plain', data: 'LEGACY_SECRET'},
    {binary: new Uint8Array([201, 202, 203]), literal: '<img src=x> [click](https://example.test)'},
  ]
  const call = record({input, output})
  const fetch = replyWith(() => cbor({_: 'ListAppToolCallsResponse', calls: [call]}))
  const list = await loadToolCalls(opts())
  expect(JSON.parse(list.rows[0]!.preview)).toEqual({file: {...output[0], bytes: 'Not recorded'}})
  fetch.mockImplementation(async () => cbor({_: 'AppToolCallResponse', call}))
  const {detail} = await loadToolCalls(opts(id))
  expect(JSON.parse(detail.input)).toEqual({file: {...output[0], bytes: 'Not recorded'}})
  expect(JSON.parse(detail.result)).toEqual([
    {...output[0], bytes: 'Not recorded'},
    {name: 'old.txt', mimeType: 'text/plain', bytes: 'Not recorded'},
    {binary: '[Binary data not shown]', literal: output[2]!.literal},
  ])
  expect(JSON.stringify([list.rows[0]!.preview, detail.input, detail.result])).not.toMatch(/BASE64_SECRET|LEGACY_SECRET|201|202|203/)
})

test('rejects a mismatched tool or call id before exposing payloads or links', async () => {
  const foreign = record({toolId: `${appId}/other`, input: 'FOREIGN_PAYLOAD'})
  const other = record({id: `${id}-extra`, input: 'FOREIGN_PAYLOAD'})
  for (const [variant, callId] of [
    [{_: 'AppToolCallResponse', call: foreign}, id],
    [{_: 'AppToolCallResponse', call: other}, id],
    [{_: 'ListAppToolCallsResponse', calls: [record(), foreign]}, ''],
  ] as const) {
    replyWith(() => cbor(variant))
    const result = await loadToolCalls(opts(callId))
    expect(result).toEqual({...emptyToolCalls(), error: expect.stringContaining('invalid')})
    expect(JSON.stringify(result)).not.toContain('FOREIGN_PAYLOAD')
  }
})

test('rejects redirects, HTTP/CBOR errors and malformed responses without exposing server text or retrying', async () => {
  for (const respond of [
    () => new Response(null, {status: 307, headers: {Location: 'https://elsewhere.test/SERVER_SECRET'}}),
    () => cbor({_: 'Error', message: 'SERVER_SECRET'}, 404),
    () => cbor({_: 'Error', message: 'SERVER_SECRET'}),
    () => new Response('SERVER_SECRET'),
    () => cbor({_: 'ListAppToolCallsResponse', calls: null}),
    () => {throw new Error('SERVER_SECRET')},
  ]) {
    const fetch = replyWith(respond)
    const result = await loadToolCalls(opts())
    expectSignedRequest(fetch, {_: 'ListAppToolCalls', toolId, limit: 51})
    expect(result).toEqual({...emptyToolCalls(), error: expect.any(String)})
    expect(result.error).not.toBe('')
    expect(result.error).not.toContain('SERVER_SECRET')
  }
})

test('does not fetch with a missing identity or unsafe runtime URL', async () => {
  const fetch = replyWith(() => cbor({_: 'ListAppToolCallsResponse', calls: []}))
  expect((await loadToolCalls({...opts(), account: caller})).error).toContain('identity')
  expect((await loadToolCalls({...opts(), server: 'https://user:SECRET@runtime.test'})).error).toContain('invalid')
  expect((await loadToolCalls({...opts(), server: ''})).error).toContain('No runtime server')
  expect(fetch).not.toHaveBeenCalled()
})
