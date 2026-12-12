import {expect, test} from 'bun:test'
import {isUsableSpaceLink, planSpaceSettings, readSpaceGeneral, readSpaceNavigation, resolveSpaceDisplay, spaceWebLink} from '../space-settings'

const a = {id: 'link-a', text: 'About', link: 'https://example.com/about'}
const b = {id: 'link-b', text: 'News', link: 'https://example.com/news'}
const home = (links = [a, b]) => ({detachedBlocks: {navigation: {children: links.map((link) => ({block: {type: 'Link', ...link}}))}}})

test('defaults match desktop and absent home fields preserve child display', () => {
  expect(readSpaceGeneral()).toEqual({showConversations: true, showActivity: true, showDocumentBrowser: true, showCollectionControls: true})
  expect(readSpaceNavigation({})).toEqual({headerLayout: '', contentWidth: 'M', showOutline: true, links: []})
  expect(resolveSpaceDisplay({contentWidth: 'L', showOutline: false, showActivity: false}, {})).toEqual({contentWidth: 'L', showOutline: false, showActivity: false})
  expect(resolveSpaceDisplay({contentWidth: 'L', showOutline: false}, {contentWidth: 'S', showOutline: true, showActivity: false})).toEqual({contentWidth: 'S', showOutline: true, showActivity: false})
})

test('writes only changed settings and preserves nested theme fields and concurrent unrelated switches', () => {
  const base = readSpaceNavigation({metadata: {theme: {headerLayout: 'Center'}}})
  expect(planSpaceSettings({}, {section: 'navigation', base, draft: {...base, headerLayout: ''}}).ops).toEqual([])
  expect(planSpaceSettings({metadata: {theme: {headerLayout: 'Center'}}}, {section: 'navigation', base, draft: {...base, headerLayout: ''}}).ops).toEqual([
    {type: 'SetAttributes', attrs: [{key: ['theme', 'headerLayout'], value: ''}]},
  ])
  const general = readSpaceGeneral()
  expect(planSpaceSettings({metadata: {showCollectionControls: false}}, {section: 'general', base: general, draft: {...general, showActivity: false}}).ops).toEqual([
    {type: 'SetAttributes', attrs: [{key: ['showActivity'], value: false}]},
  ])
})

test('round trips authored order through the detached Group and clears all links without touching Home', () => {
  expect(readSpaceNavigation(home()).links).toEqual([a, b])
  const empty = readSpaceNavigation({})
  const base = readSpaceNavigation(home())
  expect(planSpaceSettings({}, {section: 'navigation', base: empty, draft: {...empty, links: [b, a]}}).ops).toEqual([
    {type: 'ReplaceBlock', block: {id: 'navigation', type: 'Group'}},
    {type: 'ReplaceBlock', block: {type: 'Link', ...b}},
    {type: 'ReplaceBlock', block: {type: 'Link', ...a}},
    {type: 'MoveBlocks', parent: 'navigation', blocks: [b.id, a.id]},
  ])
  expect(planSpaceSettings(home(), {section: 'navigation', base, draft: {...base, links: [b, a]}}).ops).toEqual([
    {type: 'MoveBlocks', parent: 'navigation', blocks: [b.id, a.id]},
  ])
  expect(planSpaceSettings(home(), {section: 'navigation', base, draft: {...base, links: []}}).ops).toEqual([
    {type: 'DeleteBlocks', blocks: [a.id, b.id]},
  ])
})

test('never overwrites a conflicting latest value, and treats already-published settings as reconciled', () => {
  const base = readSpaceNavigation({})
  const draft = {...base, contentWidth: 'L' as const, showOutline: false}
  expect(planSpaceSettings({metadata: {contentWidth: 'S'}}, {section: 'navigation', base, draft})).toEqual({conflicts: ['contentWidth'], ops: []})
  expect(planSpaceSettings({metadata: {contentWidth: 'L', showOutline: false}}, {section: 'navigation', base, draft})).toEqual({conflicts: [], ops: []})
  expect(planSpaceSettings(home([a]), {section: 'navigation', base, draft: {...draft, links: [b]}})).toEqual({conflicts: ['links'], ops: []})
})

test('accepts only usable absolute destinations and rejects malformed web input', () => {
  expect(spaceWebLink(' https://example.com/path?q=a#b ')).toBe('https://example.com/path?q=a#b')
  for (const value of ['https://', 'https:example.com', 'ftp://example.com', 'javascript:alert(1)', '//example.com', 'https://user:pass@example.com']) expect(spaceWebLink(value)).toBeNull()
  expect(isUsableSpaceLink({...a, link: 'hm://z6MktvG6kqNn52qjFnQNpZp731QrrY5hhKHLNu238b7QzaPK/mobile'})).toBe(true)
  expect(isUsableSpaceLink({...a, text: '  '})).toBe(false)
})
