import {expect, test} from 'bun:test'
import {prepareAskContext} from '../ask-context'
import {pageContextPart} from '../page-context-wire'

const seed = 'hm://z6MkfzKMhF9k1oPaQsShWAg8xJzbWf5kaZgn1MkeZvhcAsmB/glossary?v=bafyreicbbm7spkg6oms7aldns42vjbzjcckjja4ksvijugdzrdo2euplwi'

test('a verified renderer selection becomes a code-point range, not selected text', () => {
  const {label, payload} = prepareAskContext('seed', seed, 'Plan', 'aBlock', 'Block 1', '😀 private', 'private', 3, 10, 1)
  expect(label).toBe('About: Plan · “private”')
  expect(pageContextPart(payload)?.lines).toEqual([`Seed page: ${seed}#aBlock[2:9]`])
})

test('transformed and stale selections fall back to a validated block', () => {
  for (const raw of ['**private**', 'different']) {
    const draft = prepareAskContext('seed', seed, 'Plan', 'aBlock', 'Block 1', raw, 'private', 0, 7, 2)
    expect(draft.label).toBe('About: Plan · Block 1')
    expect(pageContextPart(draft.payload)?.lines).toEqual([`Seed page: ${seed}#aBlock`])
  }
})

test('only the disclosed web address appears in the chip and wire payload', () => {
  const {label, payload} = prepareAskContext('web', 'https://user:secret@example.com/plan?token=1#session', 'Hidden', '', '', '', '', 0, 0, 3)
  expect(label).toBe('Web page · https://example.com/plan')
  expect(pageContextPart(payload)?.lines).toEqual(['Web page: https://example.com/plan'])
  expect(prepareAskContext('web', 'file:///secret', '', '', '', '', '', 0, 0, 4).payload).toBe('')
})
