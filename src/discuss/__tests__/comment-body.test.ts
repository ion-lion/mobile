import {expect, test} from 'bun:test'
import {commentMarkdown} from '../logic'

for (const type of ['FutureWidget', 'Link', 'Nostr', 'Paragraph']) {
  test(`a ${type} discussion block retains its body`, () => {
    const block = {id: 'probe', type, text: 'Instrument reading', annotations: [], attributes: {}}
    expect(commentMarkdown([{block}], 'http://localhost:4790')).toBe('Instrument reading')
  })
}

test('a textless fallback stays labelled and its target does not become a Markdown link', () => {
  const block = {id: 'empty', type: 'FutureWidget', link: 'https://example.invalid/target'}
  expect(commentMarkdown([{block}], 'http://localhost:4790')).toBe('Unsupported block: FutureWidget')
})
