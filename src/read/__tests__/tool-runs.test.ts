import {afterEach, expect, test} from 'bun:test'
import {agentSignerFromSeed, encodeAgentEnvelope} from '../../agents/envelope'
import {encode} from '../../crypto/cbor'
import {callPublishedTool, getToolHostRun, namedToolEnvironment, testToolDraft} from '../tool-runs'

const signer = agentSignerFromSeed(new Uint8Array(32).fill(17))
const now = 1796651400000
const appId = `hm://${signer.accountId}/app`
const toolId = `${appId}/echo`
const target = {server: 'https://example.test/hm/api/agents/', appId, toolId}
const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })

function fixture(action: Record<string, unknown>, reply: unknown, url = 'https://example.test/hm/api/agents/message') {
  let attempts = 0
  globalThis.fetch = (async (input, init) => {
    attempts += 1
    expect(input).toBe(url)
    expect(init?.method).toBe('POST')
    expect(init?.redirect).toBe('error')
    expect(init?.body).toEqual(encodeAgentEnvelope(signer, action, now))
    return new Response(encode(reply))
  }) as typeof fetch
  return () => attempts
}

test('checks host status through the legacy endpoint without invoking the tool', async () => {
  const requests = fixture({_: 'GetAppRun', appId}, {_: 'AppRunResponse', run: null}, 'https://example.test/api/message')
  expect(await getToolHostRun('https://example.test', appId, signer, now)).toBeNull()
  expect(requests()).toBe(1)
})

test('signs the explicit host and tool and keeps false, zero and the returned call version', async () => {
  const input = {active: false, count: 0}
  const requests = fixture({_: 'CallAppTool', appId, toolId, input}, {
    _: 'AppToolCallResponse', call: {id: 'one', caller: signer.accountId, appId, toolId, toolVersion: 'version', output: input, durationMs: 0},
  })
  expect(await callPublishedTool(target, input, signer, now)).toEqual({callId: 'one', toolVersion: 'version', output: input, durationMs: 0})
  expect(requests()).toBe(1)
})

test('keeps a draft execution error and printed output without inventing a call ID', async () => {
  const source = 'export default () => null'
  fixture({_: 'TestAppTool', appId, toolId, input: {}, source}, {
    _: 'AppToolTestResponse', test: {error: 'Example failure', logs: 'Example log', durationMs: 22},
  })
  expect(await testToolDraft(target, {source}, {}, signer, now)).toEqual({error: 'Example failure', logs: 'Example log', durationMs: 22})
})

test('does not accept a call from the wrong host or retry a lost reply', async () => {
  const calls = fixture({_: 'CallAppTool', appId, toolId, input: {}}, {
    _: 'AppToolCallResponse', call: {id: 'one', appId: 'another host', toolId, caller: signer.accountId},
  })
  await expect(callPublishedTool(target, {}, signer, now)).rejects.toThrow('outcome is unknown')
  expect(calls()).toBe(1)
  let attempts = 0
  globalThis.fetch = (async () => { attempts += 1; throw new Error('Offline') }) as typeof fetch
  await expect(callPublishedTool(target, {}, signer, now)).rejects.toThrow('Check Calls')
  expect(attempts).toBe(1)
})

test('rejects unsafe signing targets before fetch and uses only the named host environment', async () => {
  let attempts = 0
  globalThis.fetch = (async () => { attempts += 1; throw new Error('Unexpected fetch') }) as typeof fetch
  await expect(callPublishedTool({...target, server: 'http://example.test'}, {}, signer, now)).rejects.toThrow('HTTPS')
  expect(attempts).toBe(0)
  expect(namedToolEnvironment({appEnvironmentUrl: 'https://app.test', agentServerUrl: 'https://agent.test'})).toBe('https://app.test')
  expect(namedToolEnvironment({agentServerUrl: 'https://agent.test'})).toBe('https://agent.test')
  expect(namedToolEnvironment({})).toBe('')
})
