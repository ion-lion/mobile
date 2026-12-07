import {expect, test} from 'bun:test'
import {contractMiss, manualToolAction, manualTools} from '../manual-tools'
import {chatRows} from '../model'
const writer = {accessRole: 'writer', definition: {tools: ['search', 'web_search', 'execute_code', 'browser', 'publish']}}
const ids = (tools: ReturnType<typeof manualTools>) => tools.map(({id}) => id)

test('only writers see available desktop grants; browser and publish are not manual callables', () => {
  expect(ids(manualTools(writer, {webTools: {search: false}, codeExec: false}, 'viewer'))).toEqual(['read', 'write', 'search'])
  expect(ids(manualTools(writer, {webTools: {search: true}, codeExec: true}, 'viewer'))).toEqual(['read', 'write', 'search', 'web_search', 'execute'])
  expect(ids(manualTools({...writer, definition: {tools: []}}, {}, 'viewer'))).toEqual(['read', 'write'])
  for (const accessRole of ['reader', 'chatter']) expect(manualTools({...writer, accessRole}, {}, 'viewer')).toEqual([])
})

test('manual RPC never continues the agent and preserves typed and raw inputs', () => {
  const entries = (o: Record<string, string>) => Object.entries(o).map(([key, value]) => ({key, value}))
  expect(manualToolAction('s', 'write', entries({address: ' ~/memory/test.md ', content: '', options: '{"dryRun":true}'}), false)).toEqual({
    _: 'InvokeSessionTool', sessionId: 's', verb: 'write', input: {address: '~/memory/test.md', content: '', options: {dryRun: true}}, continueAgent: false,
  })
  expect(manualToolAction('s', 'read', entries({address: 'hm://example'}), false).input).toEqual({address: 'hm://example'})
  expect(manualToolAction('s', 'search', entries({query: 'Seed', pageSize: '5', includeBody: 'false'}), false).input).toEqual({tool: 'search', input: {query: 'Seed', pageSize: 5, includeBody: false}})
  expect(manualToolAction('s', 'search', entries({input: '{"newField":[1] }'}), true).input).toEqual({tool: 'search', input: {newField: [1]}})
  expect(() => manualToolAction('s', 'write', entries({address: 'hm://example', options: '{'}), false)).toThrow('Options must be valid JSON')
  expect(() => manualToolAction('s', 'search', entries({input: '{'}), true)).toThrow('Input must be valid JSON')
  expect(contractMiss({contract: '...'})).toBe(true)
})

test('only the originating account gets You; the result updates the same card after reload', () => {
  const events = [
    {id: 'call', seq: 1, createdAt: 1, event: {type: 'tool_call', id: 't', name: 'read', input: {}, actor: 'user', meta: {accountId: 'writer'}}},
    {id: 'result', seq: 2, createdAt: 2, event: {type: 'tool_result', toolCallId: 't', name: 'read', output: {contract: '...'}, actor: 'user'}},
  ]
  expect(chatRows(events.slice(0, 1), undefined, 'writer')[0]).toMatchObject({id: 'call', chip: 'You', status: 'Running'})
  expect(chatRows(events, undefined, 'writer')).toMatchObject([{id: 'call', chip: 'You', status: 'Contract'}])
  expect(chatRows(events, undefined, 'owner')).toMatchObject([{id: 'call', chip: 'Human tool call', mine: false}])
})
