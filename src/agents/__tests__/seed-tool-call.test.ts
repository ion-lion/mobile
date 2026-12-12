import {expect, test} from 'bun:test'
import {seedToolCall} from '../seed-tool-call'
import {chatRows} from '../model'

const tool = 'hm://z6MktvG6kqNn52qjFnQNpZp731QrrY5hhKHLNu238b7QzaPK/apps/weather/forecast'
const input = {tool, input: null}

test('uses the exact moved address, executed version and persisted run ID; collects session files', () => {
  const moved = tool.replace('/weather/', '/new-weather/')
  expect(seedToolCall('call', input, {
    callId: 'record-42', toolId: moved, toolVersion: 'pinned',
    result: {long: 'a'.repeat(5000), file: {name: 'forecast.csv', mimeType: 'text/csv', size: 0, attachment: 'attachment:one'}, fake: {name: 'not a file'}},
  }, false)).toMatchObject({title: 'forecast', toolUrl: `${moved}?v=pinned`, runUrl: `${moved}/:call/record-42`, input: null, files: ['forecast.csv']})
})

test('invalid and unrelated destinations cannot identify a Seed call or its run', () => {
  expect(seedToolCall('search', input, {callId: 'fake'}, false)).toBeUndefined()
  expect(seedToolCall('call', {tool: 'mcp__weather', input: {url: tool}}, {callId: 'fake'}, false)).toBeUndefined()
  expect(seedToolCall('call', {tool: `${tool}/:calls`}, {}, false)).toBeUndefined()
  expect(seedToolCall('call', input, {result: {callId: 'nested'}}, false)?.runUrl).toBe('')
  expect(seedToolCall('call', input, {callId: 'not-a-receipt'}, true)?.runUrl).toBe('')
})

test('updates the same transcript row and distinguishes absent, null and failure', () => {
  const call = {id: 'row', seq: 1, createdAt: 1, event: {type: 'tool_call', name: 'call', id: 'model-id', input}}
  const result = {id: 'result', seq: 2, createdAt: 2, event: {type: 'tool_result', name: 'call', toolCallId: 'model-id'}}
  expect(chatRows([call])[0]).toMatchObject({id: 'row', status: 'Running', toolInput: 'null', seedRunUrl: ''})
  expect(chatRows([call, {...result, event: {...result.event, output: {callId: 'record-id', result: null}}}])[0]).toMatchObject({id: 'row', status: 'Done', toolOutput: 'null', seedRunUrl: `${tool}/:call/record-id`})
  expect(chatRows([call, {...result, event: {...result.event, error: 'No access'}}])[0]).toMatchObject({id: 'row', status: 'Failed', toolOutput: '"No access"', seedRunUrl: ''})
})
