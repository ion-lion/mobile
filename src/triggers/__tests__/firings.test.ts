import {expect, test} from 'bun:test'
import {triggerHistory} from '../firings'

const host = 'hm://account/host'
const doc = `${host}/trigger`
const firing = {id: 'one', status: 'created', createdAt: 1000, activitySummary: 'A document changed'}
const reply = (firings: unknown[]) => ({
  _: 'ListHostTriggersResponse',
  hostId: host,
  active: true,
  triggers: [{trigger: {documentId: doc}, firings}],
  errors: [],
})

test('a successful empty history is distinct from a missing or inactive runtime', () => {
  expect(triggerHistory(reply([]), host, doc)).toEqual({state: 'ready', firings: []})
  for (const wire of [null, {...reply([]), active: false}, {...reply([]), triggers: []}]) {
    expect(triggerHistory(wire, host, doc)).toEqual({state: 'unavailable'})
  }
})

test('only the exact host and signed trigger can provide history', () => {
  expect(triggerHistory(reply([firing]), `${host}-other`, doc)).toEqual({state: 'unavailable'})
  expect(triggerHistory(reply([firing]), host, `${doc}-other`)).toEqual({state: 'unavailable'})
  expect(triggerHistory({...reply([]), errors: [{documentId: doc, error: 'private'}]}, host, doc)).toEqual({
    state: 'unavailable',
  })
})

test('projects each recorded status in newest-first order and excludes secrets and raw errors', () => {
  const inputs = ['created', 'running', 'succeeded', 'failed', 'error', 'delivered', 'no-listener', 'escalated', 'unknown']
  const labels = [
    'Started a session', 'Running', 'Succeeded', 'Failed', 'Failed', 'Delivered', 'Nobody listening', 'Escalated',
    'Status unavailable',
  ]
  const wire = reply(inputs.map((status, i) => ({...firing, id: `id-${i}`, status, createdAt: i, error: 'private'})))
  const result = triggerHistory({...wire, triggers: [{...wire.triggers[0], webhookSecret: 'private'}]}, host, doc)
  expect(result).toEqual({
    state: 'ready',
    firings: inputs.map((status, i) => ({
      id: `id-${i}`,
      createdAt: i,
      label: labels[i],
      failed: status === 'failed' || status === 'error',
      summary: firing.activitySummary,
    })).reverse(),
  })
})

test('retains exact call and session IDs, prioritizes recorded calls, and does not route headless runs', () => {
  const result = triggerHistory(reply([
    {...firing, toolCallId: 'call-a', sessionId: 'ignored-session'},
    {...firing, id: 'two', status: 'escalated', sessionId: 'session-b'},
    {...firing, id: 'three', status: 'running', runId: 'run-only'},
  ]), host, doc)
  if (result.state !== 'ready') throw new Error('Expected a ready history')
  expect(result.firings.map((row) => row.target)).toEqual([
    {kind: 'call', id: 'call-a'},
    {kind: 'session', id: 'session-b'},
    undefined,
  ])
})

test('rejects malformed, duplicate or oversized histories instead of showing a false empty state', () => {
  for (const firings of [[firing, firing], [null], [{...firing, createdAt: Infinity}], Array(26).fill(firing)]) {
    expect(triggerHistory(reply(firings), host, doc)).toEqual({state: 'unavailable'})
  }
})
