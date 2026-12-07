import {expect, test} from 'bun:test'
import {commentDraftForPost} from '../draft'

const chip = {source: '[link](seed-mention:0)', kind: 'account', label: 'Saved alias', href: 'hm://person/:profile'}

test('only registered, still-present atoms become comment mentions', () => {
  const raw = '@ordinary [link](seed-mention:9)'
  expect(commentDraftForPost(raw, [chip])).toEqual({text: raw, mentions: []})
  const post = commentDraftForPost(`${raw} \uE000${chip.source}${chip.source}`, [chip])
  expect(post.text).toBe(`${raw} \uE000\uE001\uE001`)
  expect(post.mentions).toEqual([{kind: chip.kind, label: chip.label, href: chip.href, token: '\uE001'}])
})
