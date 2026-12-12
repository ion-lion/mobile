import {expect, test} from 'bun:test'
import {eventInfo} from '../event-info'
import {chatRows} from '../model'

test('uses model-facing Markdown and separates sender, signer and context', () => {
  const info = eventInfo({type: 'message', role: 'user', rawMarkdown: '**exact**', content: 'visible', contextLines: ['page', 'block'], meta: {accountId: 'sender', signerId: 'key'}})
  expect(info.source).toBe('**exact**')
  expect(info.context).toBe('page\nblock')
  expect(info.details).toEqual([{label: 'Sending account', value: 'sender'}, {label: 'Signed by', value: 'key'}])
})

test('keeps long and empty tool results and reports pending and error distinctly', () => {
  const call = {type: 'tool_call', input: null}
  expect(eventInfo(call).source).toBe('null')
  expect(eventInfo(call).output).toBe('Waiting for output…')
  expect(eventInfo(call, {output: ''}).output).toBe('(Empty)')
  expect(eventInfo(call, {}).output).toBe('Not recorded')
  expect(eventInfo(call, {output: 'x'.repeat(6000)}).output).toHaveLength(6000)
  expect(eventInfo(call, {error: 'no'})).toMatchObject({output: 'no', failed: true})
})

test('keeps measured zero distinct from unrecorded stats and uses durable row IDs', () => {
  const e = {type: 'tool_call', id: 'call-local', name: 'read', actor: 'user', input: {}}
  expect(chatRows([{id: 'event-durable', seq: 1, createdAt: 1, event: e}])[0]).toMatchObject({eventId: 'event-durable', mine: true})
  expect(eventInfo({type: 'message', meta: {durationMs: 0, usage: {output: 0}}}).details).toContainEqual({label: 'Output tokens', value: '0'})
  expect(eventInfo({type: 'message'}).details).toContainEqual({label: 'Output tokens', value: 'Not recorded'})
})
