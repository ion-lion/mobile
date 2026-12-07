import {expect, test} from 'bun:test'
import {webFrameSrc} from './web-url'

test('the launch projection preserves explicit default ports and leaves ASCII authorities alone', () => {
  expect(webFrameSrc('HTTP://bücher.example:00080?#')).toBe('HTTP://xn--bcher-kva.example:00080?#')
  for (const url of ['https://[::1]:443/über', 'HtTpS://Web.Example:443/?x=%2f&x=+']) {
    expect(webFrameSrc(url)).toBe(url)
  }
})

test('IDN conversion does not launder invalid URLs, userinfo or escaped authorities into launch hosts', () => {
  for (const url of [
    'https://@bücher.example', 'https://user:pass@bücher.example', 'https://bücher%2eexample',
    'https://bücher.example\\other', 'https://bücher.example/white space', 'https://bücher.example:65536',
    'https://bücher.example/\ud800', 'file://bücher.example',
  ]) {
    expect(webFrameSrc(url)).toBe('')
  }
})
