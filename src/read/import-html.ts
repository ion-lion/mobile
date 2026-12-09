import {Parser} from 'htmlparser2'
import {importMarkdown, MAX_MARKDOWN_IMPORT_BYTES, type MarkdownImportResult} from './import-markdown'

export const MAX_HTML_IMPORT_BYTES = 256 * 1024
export type HtmlImportOptions = {filename?: string; finalUrl?: string; sourceTitle?: string}

type Element = {tag: string; children: Child[]; href?: string; alt?: string}
type Child = string | Element
const omitted = new Set('script style template noscript iframe object embed svg math form'.split(' '))
const boundary = new Set(
  'p div section article header footer main aside nav figure figcaption blockquote table tr dl dt dd'.split(' '),
)
const invalid = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\p{Surrogate}]/u
const compact = (s: string) => s.replace(/\s+/gu, ' ').trim()
// Encode prose punctuation, rather than interpolating HTML text as Markdown syntax.
const prose = (s: string) => s.replace(/[!-\/:-@\[-`{-~]/g, (c) => `&#${c.charCodeAt(0)};`)
const plain = (e: Element): string => e.children.map((v) => (typeof v === 'string' ? v : plain(v))).join('')
function destination(raw?: string, base?: string) {
  if (!raw || raw.length > 4096 || /[\p{Cc}\\<>]/u.test(raw)) return
  try {
    const u = new URL(raw, base)
    if (/^https?:$/.test(u.protocol) && !u.username && !u.password && u.href.length <= 4096)
      return u.href.replaceAll('&', '&amp;')
  } catch {
    /* Unresolved references stay text. */
  }
}

/** Convert decoded HTML without constructing a browser DOM or fetching any resource. */
export function importHtml(
  source: string,
  {filename = '', finalUrl, sourceTitle}: HtmlImportOptions = {},
): MarkdownImportResult {
  if (source.length > MAX_HTML_IMPORT_BYTES || new TextEncoder().encode(source).length > MAX_HTML_IMPORT_BYTES)
    throw new Error('HTML imports are limited to 256 KiB.')
  if (invalid.test(source)) throw new Error('Invalid HTML text.')
  if (finalUrl && (finalUrl.length > 4096 || !destination(finalUrl))) throw new Error('Invalid final URL.')
  const root: Element = {tag: '', children: []}
  const stack = [root]
  let nodes = 0,
    skipped = 0
  let title = compact(sourceTitle ?? '')
  new Parser({
    onopentag(tag, attrs) {
      if (++nodes > 8192 || stack.length + skipped > 48) throw new Error('HTML is too complex.')
      if (skipped || omitted.has(tag) || Object.hasOwn(attrs, 'hidden')) {
        skipped++
        return
      }
      const e: Element = {tag, children: [], href: tag === 'img' ? attrs.src : attrs.href, alt: attrs.alt}
      stack.at(-1)!.children.push(e)
      stack.push(e)
    },
    ontext(text) {
      if (!skipped) stack.at(-1)!.children.push(text)
    },
    onclosetag() {
      if (skipped) {
        skipped--
        return
      }
      const e = stack.pop()!
      if (e.tag === 'title' && !title) title = compact(plain(e))
    },
  }).end(source)

  const notices = new Set<'unsafe-image' | 'unsafe-link'>()
  // Budget the intermediate representation too: resolving many short references may
  // otherwise duplicate a long base URL, even though the input itself is small.
  let size = 0
  const charge = (s: string) => {
    size += s.length
    if (size > MAX_MARKDOWN_IMPORT_BYTES) throw new Error('Converted HTML exceeds the Markdown import limit.')
    return s
  }
  function render(v: Child): string {
    if (typeof v === 'string') return charge(prose(v.replace(/[\t\r\n\f ]+/g, ' ')))
    const {tag, children} = v
    if (tag === 'head' || tag === 'title') return ''
    const content = () => children.map((n) => render(n)).join('')
    if (tag === 'br') return '  \n'
    if (tag === 'pre' || tag === 'code') {
      const text = plain(v)
      let length = tag === 'pre' ? 3 : 1
      for (const match of text.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1)
      const fence = '`'.repeat(length)
      return charge(
        tag === 'pre'
          ? `\n\n${fence}\n${text}${text.endsWith('\n') ? '' : '\n'}${fence}\n\n`
          : `${fence} ${text.replace(/\s+/g, ' ')} ${fence}`,
      )
    }
    if (tag === 'a' || tag === 'img') {
      const url = destination(v.href, finalUrl)
      const label = tag === 'a' ? content() : charge(prose(compact(v.alt ?? '')))
      if (!url) {
        notices.add(tag === 'a' ? 'unsafe-link' : 'unsafe-image')
        return label
      }
      return `${tag === 'img' ? '!' : ''}[${label}](<${charge(url)}>)`
    }
    if (tag === 'ol' || tag === 'ul') {
      const items = children.filter((c): c is Element => typeof c !== 'string' && c.tag === 'li')
      const list = items
        .map((li, i) => {
          const mark = tag === 'ul' ? '-' : `${i + 1}.`
          const body = li.children
            .map((c) => render(c))
            .join('')
            .trim()
          return `${mark} ${body.replace(/\n/g, '\n' + ' '.repeat(mark.length + 1))}`
        })
        .join('\n')
      return `\n\n${list}\n\n`
    }
    const body = content()
    if (/^h[1-6]$/.test(tag)) return `\n\n${'#'.repeat(Number(tag[1]))} ${body.trim()}\n\n`
    if (boundary.has(tag)) return `\n\n${body.trim()}\n\n`
    if (tag === 'b' || tag === 'strong') return `**${body}**`
    if (tag === 'i' || tag === 'em') return `*${body}*`
    return body
  }
  if (title.length > 512 || invalid.test(title)) throw new Error('Invalid or oversized HTML title.')
  const header = title ? `---\ntitle: ${JSON.stringify(title)}\n---\n` : ''
  const result = importMarkdown(header + render(root).trim(), filename.replace(/\.html?$/i, ''))
  for (const code of notices)
    if (!result.warnings.some((w) => w.code === code))
      result.warnings.push({
        code,
        message:
          code === 'unsafe-image'
            ? 'An image without a safe source was kept as text.'
            : 'A link without a safe destination was kept as text.',
      })
  return result
}
