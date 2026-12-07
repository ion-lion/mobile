import {decodeHTMLStrict} from 'entities'
import {Marked, type Token, type Tokens} from 'marked'
import {CID} from 'multiformats/cid'
import {isMap, isScalar, parseDocument} from 'yaml'
import type {HMAnnotation, HMBlockNode} from '../crypto/types'

export const MAX_MARKDOWN_IMPORT_BYTES = 256 * 1024
const MAX_FRONTMATTER_BYTES = 8 * 1024
const MAX_DEPTH = 32
const MAX_BLOCKS = 2_048
const MAX_LINES = 3_000
const MAX_ANNOTATIONS_PER_BLOCK = 256
const MAX_TITLE_LENGTH = 512
const parser = new Marked({gfm: true})

const messages = {
  'frontmatter-fields': 'Only the frontmatter title was imported.',
  'heading-level': 'Some heading levels were adjusted to fit the document hierarchy.',
  'raw-html': 'Raw HTML was kept as literal text.',
  'unsupported-block': 'Unsupported Markdown blocks were kept as literal text.',
  'unsafe-link': 'Unsafe or unresolved links were imported as text, without a destination.',
  'unsafe-image': 'Unsafe or unresolved images were imported as text, without a source.',
  'inline-image': 'Inline images were imported as text or links instead of images.',
  'link-title': 'Some link titles were not imported.',
  'list-start': 'Non-default ordered-list starts are stored, but the mobile reader displays lists from 1.',
  'task-list': 'Task checkboxes were imported as non-interactive text.',
  'code-info': 'Extra code fence options were not imported.',
} as const

export type MarkdownImportWarning = {code: keyof typeof messages; message: string}
export type MarkdownImportResult = {title: string; blocks: HMBlockNode[]; warnings: MarkdownImportWarning[]}
export class MarkdownImportError extends Error {
  constructor(
    readonly code: 'too-large' | 'too-complex' | 'invalid-text' | 'invalid-frontmatter',
    message: string,
  ) {
    super(message)
    this.name = 'MarkdownImportError'
  }
}

function tooComplex(): never {
  throw new MarkdownImportError(
    'too-complex',
    'This Markdown document has too many blocks, marks, or levels of nesting.',
  )
}

const byteLength = (text: string) => new TextEncoder().encode(text).length
const INVALID_TEXT = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\p{Surrogate}]/u
const titleText = (text: string) => text.replace(/\s+/gu, ' ').trim()

type Warn = (code: keyof typeof messages) => void

// Read only scalar `title` directly from the YAML AST. Never resolve aliases, merge keys,
// custom tags, or arbitrary metadata (e.g. cover, type, or an app environment URL).
function takeFrontmatter(source: string, warn: Warn): {body: string; title?: string} {
  const fence = /^---[ \t]*\n/g
  const opener = fence.exec(source)
  if (!opener) return {body: source}
  const from = opener[0].length
  const closer = /^---[ \t]*$/gm
  closer.lastIndex = from
  const close = closer.exec(source)
  // A standalone leading rule is Markdown, not a frontmatter opener. Treat a
  // key-value looking header without a closing fence as malformed frontmatter.
  if (!close && !/^[ \t]*[\w-]+[ \t]*:/.test(source.slice(from))) return {body: source}
  const invalid = () =>
    new MarkdownImportError('invalid-frontmatter', 'Frontmatter must be a closed YAML mapping with a plain text title.')
  if (!close) throw invalid()
  const header = source.slice(from, close.index)
  if (byteLength(header) > MAX_FRONTMATTER_BYTES)
    throw new MarkdownImportError('too-large', 'Markdown frontmatter exceeds 8 KiB.')
  const doc = parseDocument(header, {strict: true, schema: 'core'})
  if (doc.errors.length || doc.warnings.length || (doc.contents !== null && !isMap(doc.contents))) throw invalid()
  let title: string | undefined
  if (isMap(doc.contents)) {
    for (const {key, value} of doc.contents.items) {
      if (!isScalar(key) || key.value !== 'title' || key.tag) {
        warn('frontmatter-fields')
        continue
      }
      if (!isScalar(value) || value.tag || typeof value.value !== 'string' || INVALID_TEXT.test(value.value))
        throw invalid()
      title = titleText(value.value)
    }
  }
  return {body: source.slice(closer.lastIndex).replace(/^\n/, ''), title}
}

// No base URL or file access: relative references and Markdown anchors cannot be
// resolved reliably. Images allow only absolute HTTP(S) and a bare IPFS CID.
function destination(href: string, image: boolean, autolink = false): string | undefined {
  const url = autolink ? href : decodeHTMLStrict(href)
  if (!url || /[\s\p{Cc}\\<>]/u.test(url)) return
  if (image && /^ipfs:\/\/[a-z0-9]+$/i.test(url)) {
    try {
      return `ipfs://${CID.parse(url.slice(7))}`
    } catch {
      return
    }
  }
  if (!image && /^(mailto|tel):[^/?#]/i.test(url)) return url
  if (!/^https?:\/\/[^/]/i.test(url) && (image || !/^hm:\/\/[^/]/i.test(url))) return
  try {
    const parsed = new URL(url)
    if (parsed.hostname && !parsed.username && !parsed.password)
      return /^hm:\/\//i.test(url) ? `hm://${url.slice(5)}` : url
  } catch {
    return
  }
}

// Check the whole lexer tree, including branches that will be kept as literal source.
function checkNesting(tokens: Token[], depth = 0): void {
  if (depth > MAX_DEPTH) tooComplex()
  for (const token of tokens) {
    if (token.type === 'list') {
      for (const item of (token as Tokens.List).items) checkNesting(item.tokens, depth + 1)
    } else if ('tokens' in token && token.tokens) {
      checkNesting(token.tokens, depth + 1)
    }
  }
}

/** Convert already-decoded Markdown to a new document's title and Seed block tree.
 * No I/O, HTML rendering, media fetching, ID reuse, or change signing. Warnings
 * are deduplicated by code; a hard failure throws before returning any blocks.
 */
export function importMarkdown(source: string, filename = ''): MarkdownImportResult {
  if (source.length > MAX_MARKDOWN_IMPORT_BYTES || byteLength(source) > MAX_MARKDOWN_IMPORT_BYTES) {
    throw new MarkdownImportError('too-large', 'Markdown imports are limited to 256 KiB.')
  }
  if (INVALID_TEXT.test(source)) throw new MarkdownImportError('invalid-text', 'This file contains invalid text.')
  const notices = new Set<keyof typeof messages>()
  const warn: Warn = (code) => {
    notices.add(code)
  }
  let count = 0
  const makeBlock = (
    type: string,
    fields: Omit<HMBlockNode['block'], 'id' | 'type'> = {},
    children?: HMBlockNode[],
  ): HMBlockNode => {
    if (++count > MAX_BLOCKS) tooComplex()
    // These IDs are scoped to a newly created document, not taken from the file.
    const block = {id: `md${count.toString(16).padStart(6, '0')}`, type, ...fields}
    return children?.length ? {block, children} : {block}
  }

  function inline(tokens: Token[], insideLink = false): {text: string; annotations: HMAnnotation[]} {
    const parts: string[] = []
    const annotations: HMAnnotation[] = []
    let end = 0
    const add = (text: string) => {
      parts.push(text)
      for (const _ of text) end++
    }
    const mark = (type: string, start: number, link?: string) => {
      if (end === start) return
      if (annotations.length >= MAX_ANNOTATIONS_PER_BLOCK) tooComplex()
      annotations.push({type, starts: [start], ends: [end], ...(link ? {link} : {})})
    }
    const walk = (ts: Token[], inLink: boolean, depth: number) => {
      if (depth > MAX_DEPTH) tooComplex()
      for (const t of ts) {
        const start = end
        switch (t.type) {
          case 'text': {
            const text = t as Tokens.Text
            if (text.tokens) walk(text.tokens, inLink, depth + 1)
            else add((text.escaped ? text.text : decodeHTMLStrict(text.text)).replace(/[ \t]*\n[ \t]*/g, ' '))
            break
          }
          case 'escape':
            add((t as Tokens.Escape).text)
            break
          case 'br':
            add('\n')
            break
          case 'codespan':
            add((t as Tokens.Codespan).text)
            mark('Code', start)
            break
          case 'strong':
          case 'em':
          case 'del':
            walk((t as Tokens.Strong | Tokens.Em | Tokens.Del).tokens, inLink, depth + 1)
            mark(t.type === 'strong' ? 'Bold' : t.type === 'em' ? 'Italic' : 'Strike', start)
            break
          case 'link': {
            const link = t as Tokens.Link
            const href = inLink ? undefined : destination(link.href, false, link.autolink)
            if (!href) warn('unsafe-link')
            if (link.title) warn('link-title')
            if (link.autolink) add(link.text)
            else walk(link.tokens, true, depth + 1)
            if (end === start) add(href || link.raw)
            if (href) mark('Link', start, href)
            break
          }
          case 'image': {
            const image = t as Tokens.Image
            const href = destination(image.href, true)
            warn(href ? 'inline-image' : 'unsafe-image')
            walk(image.tokens, true, depth + 1)
            if (end === start) add(href || image.raw)
            else if (href && (inLink || href.startsWith('ipfs://'))) add(` (${href})`)
            if (href && !inLink && !href.startsWith('ipfs://')) mark('Link', start, href)
            break
          }
          case 'html':
            warn('raw-html')
            add(t.raw)
            break
          case 'checkbox':
            warn('task-list')
            add((t as Tokens.Checkbox).checked ? '[x] ' : '[ ] ')
            break
          default:
            warn('unsupported-block')
            add(t.raw)
        }
      }
    }
    walk(tokens, insideLink, 0)
    return {text: parts.join(''), annotations}
  }

  function prose(tokens: Token[]): HMBlockNode {
    const candidate = tokens[0]
    if (tokens.length === 1 && candidate?.type === 'image') {
      const image = candidate as Tokens.Image
      const link = destination(image.href, true)
      if (link) {
        const title = image.title ? decodeHTMLStrict(image.title) : ''
        const width = /^width=(\d{1,5})$/.exec(title)
        const attributes = width ? {width: Number(width[1])} : title ? {name: title} : undefined
        return makeBlock('Image', {...inline(image.tokens, true), link, ...(attributes ? {attributes} : {})})
      }
    }
    return makeBlock('Paragraph', inline(tokens))
  }

  function convert(tokens: Token[], depth: number, promoted = false): HMBlockNode[] {
    if (depth > MAX_DEPTH) tooComplex()
    const root: HMBlockNode[] = []
    const headings: {level: number; children: HMBlockNode[]}[] = []
    for (const t of tokens) {
      if (t.type === 'heading') {
        const h = t as Tokens.Heading
        while (headings.length && headings.at(-1)!.level >= h.depth) headings.pop()
        const parent = headings.at(-1)
        if (h.depth !== (parent ? parent.level + 1 : promoted && h.depth > 1 ? 2 : 1)) warn('heading-level')
        const children: HMBlockNode[] = []
        const node = makeBlock('Heading', {...inline(h.tokens), attributes: {childrenType: 'Group'}})
        node.children = children
        ;(parent?.children ?? root).push(node)
        headings.push({level: h.depth, children})
        continue
      }
      const target = headings.at(-1)?.children ?? root
      switch (t.type) {
        case 'space':
        case 'def':
          break
        case 'paragraph':
          target.push(prose((t as Tokens.Paragraph).tokens))
          break
        case 'text': {
          const text = t as Tokens.Text
          target.push(prose(text.tokens ?? [text]))
          break
        }
        case 'code': {
          const code = t as Tokens.Code
          const info = code.lang?.trim() ?? ''
          const language = /^[\w+#.-]{1,64}(?=\s|$)/.exec(info)?.[0]
          if (info && language !== info) warn('code-info')
          target.push(makeBlock('Code', {text: code.text, ...(language ? {attributes: {language}} : {})}))
          break
        }
        case 'list': {
          const list = t as Tokens.List
          const attributes: Record<string, unknown> = {childrenType: list.ordered ? 'Ordered' : 'Unordered'}
          if (list.ordered && list.start !== 1) {
            warn('list-start')
            attributes.start = String(list.start)
          }
          const items = list.items.map((item) => {
            // Marked places tight-list checkboxes before the item's first text token.
            // In loose lists it places the checkbox inside that paragraph instead.
            const [checkbox, next, ...tail] = item.tokens
            const body =
              checkbox?.type === 'checkbox'
                ? next?.type === 'paragraph' || next?.type === 'text'
                  ? [{...next, tokens: [checkbox, ...((next as Tokens.Text).tokens ?? [next])]}, ...tail]
                  : [{type: 'text', raw: checkbox.raw, tokens: [checkbox]}, ...item.tokens.slice(1)]
                : item.tokens
            const [first, ...rest] = convert(body, depth + 1)
            if (!first) return makeBlock('Paragraph', {text: ''})
            if (!rest.length && first.block.type !== 'Slot') return first
            if (first.block.type === 'Paragraph') {
              first.block.attributes = {childrenType: 'Group'}
              first.children = rest
              return first
            }
            return makeBlock('Paragraph', {text: '', attributes: {childrenType: 'Group'}}, [first, ...rest])
          })
          target.push(makeBlock('Slot', {attributes}, items))
          break
        }
        case 'blockquote': {
          const quote = t as Tokens.Blockquote
          if (quote.tokens.every((b) => b.type === 'paragraph' || b.type === 'text' || b.type === 'space')) {
            target.push(makeBlock('Slot', {attributes: {childrenType: 'Blockquote'}}, convert(quote.tokens, depth + 1)))
            break
          }
          // The reader can't keep quote styling on descendants of compound blocks.
          warn('unsupported-block')
          target.push(makeBlock('Code', {text: t.raw.replace(/\n$/, '')}))
          break
        }
        default:
          warn(t.type === 'html' ? 'raw-html' : 'unsupported-block')
          target.push(makeBlock('Code', {text: t.raw.replace(/\n$/, '')}))
      }
    }
    return root
  }

  try {
    const {body, title: explicitTitle} = takeFrontmatter(source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'), warn)
    // Limit multi-line input before lexing; per-token limits alone permit expensive
    // lexer work on thousands of short blocks that will then be rejected anyway.
    let lines = 1
    for (let i = body.indexOf('\n'); i !== -1; i = body.indexOf('\n', i + 1)) {
      if (++lines > MAX_LINES) tooComplex()
    }
    const tokens = parser.lexer(body)
    checkNesting(tokens)
    const firstIndex = tokens.findIndex((t) => t.type !== 'space')
    const first = tokens[firstIndex]
    let headingTitle = ''
    let promoted = false
    if (!explicitTitle && first?.type === 'heading' && (first as Tokens.Heading).depth === 1) {
      const before = notices.size
      const {text, annotations} = inline((first as Tokens.Heading).tokens)
      headingTitle = titleText(text)
      // A title can't carry annotations; retain a styled/linked heading in the body.
      if (headingTitle && !annotations.length && notices.size === before) {
        tokens.splice(firstIndex, 1)
        promoted = true
      }
    }
    const basename = filename.split(/[\\/]/).pop() ?? ''
    const fallback = titleText(
      basename.replace(/\.(md|markdown|mdown|mkd|mkdn)$/i, '').replace(/[\u0000-\u001F\u007F]/g, ''),
    )
    const title = explicitTitle || headingTitle || (!INVALID_TEXT.test(fallback) && fallback) || 'Untitled'
    if (title.length > MAX_TITLE_LENGTH)
      throw new MarkdownImportError('too-large', 'The imported title exceeds 512 characters.')
    return {
      title,
      blocks: convert(tokens, 0, promoted),
      warnings: [...notices].map((code) => ({code, message: messages[code]})),
    }
  } catch (err) {
    if (err instanceof RangeError) tooComplex()
    throw err
  }
}
