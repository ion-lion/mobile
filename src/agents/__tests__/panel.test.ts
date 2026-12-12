import {expect, test} from 'bun:test'
import {agentKey, chatActivity, groupPanelAgents, recordSeen, replyUnread, seenKey} from '../panel'

const agents = [
  {server: 'one', id: 'hm://space-a/agent', name: 'Helper'},
  {server: 'two', id: 'hm://space-b/agent', name: 'Helper'},
  {server: 'one', id: 'hm://space-c/agent', name: 'Helper'},
  {server: 'one', id: 'shared-1', name: 'Helper'},
]
const titles = new Map([['space-a', 'Alpha'], ['space-b', 'Beta']])

test('orders the current space first, preserving unknown homes and placing shared agents last', () => {
  const groups = groupPanelAgents(agents, 'space-b', titles)
  expect(groups.map(g => [g.title, g.current])).toEqual([
    ['Beta', true], ['Alpha', false], ['Unnamed space', false], ['Shared with you', false],
  ])
  expect(groups.at(-1)?.rows[0]?.server).toBe('one')
  expect(groupPanelAgents(agents, '', titles).map(g => g.key)).toEqual(['space-a', 'space-b', 'space-c', 'shared'])
})

test('keys isolate the same chat on different servers and identities', () => {
  expect(agentKey('one', 'same')).not.toBe(agentKey('two', 'same'))
  expect(seenKey('me', 'one', 'same')).not.toBe(seenKey('you', 'one', 'same'))
  expect(seenKey('me', 'one', 'same')).not.toBe(seenKey('me', 'two', 'same'))
})

test('an older rendered reply cannot clear a later reply or roll back a seen position', () => {
  const seen = new Map<string, number>()
  const key = seenKey('me', 'one', 'chat')
  const reply = {messageAt: 120, messageFrom: 'agent'}
  expect(recordSeen(seen, key, 110)).toBe(true)
  expect(replyUnread(reply, seen.get(key)!)).toBe(true)
  expect(recordSeen(seen, key, 120)).toBe(true)
  expect(recordSeen(seen, key, 110)).toBe(false)
  expect(replyUnread(reply, seen.get(key)!)).toBe(false)
  expect(replyUnread({messageAt: 130, messageFrom: 'user'}, seen.get(key)!)).toBe(false)
})

test('labels active work and failures separately from the unread flag', () => {
  expect(chatActivity('streaming', true, true)).toBe('Running a tool')
  expect(chatActivity('streaming', false, true)).toBe('Working')
  expect(chatActivity('error', false, true)).toBe('Error')
  expect(chatActivity('idle', false, true)).toBe('New reply')
  expect(chatActivity('idle', false, false)).toBe('')
})
