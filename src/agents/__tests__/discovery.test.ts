import {expect, test} from 'bun:test'
import {agentSpace, groupDiscoveredAgents, mapServers, mountedAgents} from '../discovery'
import {normalizeAgentServerUrl} from '../envelope'

test('the same origin can name different runtime paths', () => {
  expect(normalizeAgentServerUrl(' HTTPS://Example.com/tenant/a/?x=1#top ')).toBe('https://example.com/tenant/a')
  expect(normalizeAgentServerUrl('https://example.com/tenant/b/')).toBe('https://example.com/tenant/b')
  expect(() => normalizeAgentServerUrl('https://name:secret@example.com')).toThrow('without credentials')
})

test('only public agent mounts in the resolved space supply exact server and document ID', () => {
  const valid = {
    id: {uid: 'site', path: ['agents', 'one']},
    metadata: {type: 'hm://hyper.media/agent', agentServerUrl: 'https://agent.example/runtime/'},
  }
  expect(mountedAgents('site', [valid, {...valid, visibility: 'PRIVATE'}, {...valid, id: {uid: 'other'}}])).toEqual([
    {host: 'https://agent.example/runtime', id: 'hm://site/agents/one'},
  ])
  expect(agentSpace('hm://site/agents/one')).toBe('site')
  expect(agentSpace('local-id')).toBe('')
})

test('discovery is bounded and preserves input order', async () => {
  let active = 0
  let peak = 0
  const result = await mapServers(Array.from({length: 10}, (_, i) => i), async (i) => {
    peak = Math.max(peak, ++active)
    await Promise.resolve()
    active--
    return i * 2
  })
  expect(peak).toBe(4)
  expect(result).toEqual([0, 2, 4, 6, 8, 10, 12, 14, 16, 18])
})


test('grouping puts the current space first and shared rows last without collapsing runtime IDs', () => {
  const groups = groupDiscoveredAgents([
    {host: 'https://b.example', agents: [{id: 'same', space: ''}, {id: 'hm://two/one', space: 'two'}]},
    {host: 'https://a.example', agents: [{id: 'same', space: ''}, {id: 'hm://one/one', space: 'one'}, {id: 'hm://two/one', space: 'two'}]},
  ], 'two')
  expect(groups.map(group => group.space)).toEqual(['two', 'one', ''])
  expect(groups[0]?.rows.map(row => row.host)).toEqual(['https://b.example', 'https://a.example'])
  expect(new Set(groups[2]?.rows.map(row => row.key)).size).toBe(2)
})
