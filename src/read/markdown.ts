// pkg:read — Seed blocks → the Read screen's rows, text as Markdown (Exact's reader dialect: ** _ ~~ ` links,
// GFM tables; no underline, no HTML). Pure. Annotation offsets are Unicode code points (see
// frontend/packages/client/src/comment.ts), so text is sliced by code point, not UTF-16 unit.

import {linkTarget, mediaUrl, refFromUrl} from './ids'
import {isTrailWebUrl} from './web-url'

export type HMAnnotation = {type: string; starts?: number[]; ends?: number[]; link?: string; attributes?: any}
export type HMBlock = {
  id: string
  type: string
  text?: string
  link?: string
  annotations?: HMAnnotation[]
  attributes?: Record<string, any>
}
export type HMBlockNode = {block: HMBlock; children?: HMBlockNode[]}

/** One row of a document, as `read.contract`'s `DocBlock` (every field always present). */
export type Person = {uid: string; name: string; avatar: string; href: string; shortId: string}
export type DocItem = {
  id: string
  href: string
  title: string
  summary: string
  date: string
  at: number
  image: string
  /** pkg:cards — up to three distinct authors (the face pile), how many more there are, and the comment count when
   * the listing response carried it (0 otherwise; never one request per row). */
  authors: Person[]
  moreAuthors: number
  comments: number
}
type TextRun = {
  start: number
  text: string
  href: string
  bold: boolean
  italic: boolean
  code: boolean
  decoration: string
}
// Half-open slices into runs: one native link per annotation, even across style changes.
type ReadSpan = {from: number; to: number; href: string}
type ReadCell = {id: string; prefix: string; runs: TextRun[]; spans: ReadSpan[]}
export type DocBlock = {
  runs: TextRun[]
  cells: ReadCell[]
  spans: ReadSpan[]
  id: string
  kind: string // text | heading | code | math | image | table | embed | query | button | media | unsupported | empty
  depth: number
  marker: string // "•", "3.", "" ; list markers for list children
  quote: boolean
  md: string
  level: number // heading: 0 = top level, 1+ = nested
  src: string
  caption: string
  href: string
  title: string
  summary: string
  symbol: string
  items: DocItem[]
  /** pkg:cards — a query's `columnCount` (Card style) and whether its first result is a full-width banner; an embed's
   * authors for its face pile. */
  columns: number
  banner: boolean
  authors: Person[]
  moreAuthors: number
}

export type Ctx = {
  markdownOnly?: boolean
  server: string
  /** Names for inline mentions (Embed annotations), keyed by their hm URL. */
  names?: Record<string, string>
}

export function emptyBlock(id: string, kind: string, depth: number): DocBlock {
  return {
    id,
    kind,
    depth,
    runs: [],
    cells: [],
    spans: [],
    marker: '',
    quote: false,
    md: '',
    level: 0,
    src: '',
    caption: '',
    href: '',
    title: '',
    summary: '',
    symbol: '',
    items: [],
    columns: 0,
    banner: false,
    authors: [],
    moreAuthors: 0,
  }
}

// ─── inline ────────────────────────────────────────────────────────────────

type Span = {start: number; end: number; type: string; link: string; key: string}
const INLINE = new Set(['Bold', 'Italic', 'Strike', 'Code', 'Link', 'Embed'])

/** Escape text so Exact's Markdown reader shows it verbatim. */
export function escapeMd(s: string): string {
  return s.replace(/[\\`*_~\[\]<!&|]/g, (c) => '\\' + c)
}
function escapeLineStart(s: string): string {
  return s.replace(
    /^([ \t]*)(#|[-+>]|\d+[.)])/gm,
    (_m, ws: string, mark: string) =>
      ws + (mark.length === 1 ? '\\' + mark : mark.slice(0, -1) + '\\' + mark.slice(-1)),
  )
}
function escapeUrl(u: string): string {
  return u.replace(/[()\\\s<>]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'))
}

// Preserve Markdown quoting for ordinary web links that need it, but only after
// the authority. Keep existing escapes and URL delimiters; never quote controls.
function inlineTarget(link: string, server: string): string {
  const dest = linkTarget(link, server)
  if (dest) return dest
  const authority = /^https?:\/\/[^/?#@\\\s]+(?=[/?#])/i.exec(link)?.[0]
  if (!authority) return ''
  const suffix = link.slice(authority.length)
  if (!/[ \\]/.test(suffix)) return ''
  const escaped = authority + suffix.replace(/[() \\]/g, escapeUrl)
  return isTrailWebUrl(escaped) ? linkTarget(escaped, server) : ''
}

function spansOf(len: number, annotations: HMAnnotation[] | undefined): Span[] {
  const spans: Span[] = []
  for (const a of annotations ?? []) {
    if (!INLINE.has(a.type)) continue // Underline, colours, sizes: no Markdown for them
    const link = a.link ?? ''
    const starts = a.starts ?? []
    const ends = a.ends ?? []
    for (let i = 0; i < starts.length; i++) {
      const start = Math.max(0, starts[i]!)
      const end = Math.min(len, ends[i] ?? -1)
      if (end > start) spans.push({start, end, type: a.type, link, key: `${a.type} ${link}`})
    }
  }
  spans.sort((x, y) => x.key.localeCompare(y.key) || x.start - y.start || x.end - y.end)
  const merged: Span[] = []
  for (const s of spans) {
    const last = merged[merged.length - 1]
    if (last && last.key === s.key && s.start <= last.end) last.end = Math.max(last.end, s.end)
    else merged.push({...s})
  }
  return merged
}

const ORDER: Record<string, number> = {Link: 0, Embed: 0, Bold: 1, Italic: 2, Strike: 3, Code: 9}

/**
 * Render a mark's whole interval before its children. Keeping outer marks open
 * across inner boundaries avoids adjacent delimiters being read as literal text.
 * Links stay outermost, and offsets remain Unicode code points throughout.
 */
export function inlineMarkdown(text: string, annotations: HMAnnotation[] | undefined, ctx: Ctx): string {
  const cps = Array.from(text ?? '')
  const spans = spansOf(cps.length, annotations)
  for (const span of spans) {
    if (span.type === 'Link' || span.type === 'Embed') continue
    while (span.start < span.end && /\s/.test(cps[span.start]!)) span.start++
    while (span.end > span.start && /\s/.test(cps[span.end - 1]!)) span.end--
  }
  const render = (start: number, end: number, marks: Span[]): string => {
    const active = marks
      .filter((m) => m.start < end && m.end > start && m.start < m.end)
      .sort((a, b) => (ORDER[a.type] ?? 5) - (ORDER[b.type] ?? 5) || a.start - b.start || b.end - a.end)
    const mark = active[0]
    if (!mark) return escapeMd(cps.slice(start, end).join(''))
    let left = Math.max(start, mark.start),
      right = Math.min(end, mark.end)
    const rest = active.filter((m) => m !== mark)
    if (mark.type !== 'Link' && mark.type !== 'Embed') {
      while (left < right && /\s/.test(cps[left]!)) left++
      while (right > left && /\s/.test(cps[right - 1]!)) right--
      if (left === right) return render(start, end, rest)
    }
    let body: string
    if (mark.type === 'Code') {
      body = styled(cps.slice(left, right).join(''), [mark])
    } else if (mark.type === 'Link' || mark.type === 'Embed') {
      const label =
        mark.type === 'Embed'
          ? escapeMd(ctx.names?.[mark.link] || mentionFallback(mark.link))
          : render(
              left,
              right,
              rest.filter((m) => m.type !== 'Link' && m.type !== 'Embed'),
            )
      const dest = inlineTarget(mark.link, ctx.server)
      body = dest ? `[${label}](${escapeUrl(dest)})` : label
    } else {
      const inner = render(left, right, rest)
      // Underscores cannot delimit intraword emphasis. Asterisks can.
      const intraword =
        (left > start && /[\p{L}\p{N}]/u.test(cps[left - 1]!)) || (right < end && /[\p{L}\p{N}]/u.test(cps[right]!))
      const delimiter = mark.type === 'Bold' ? '**' : mark.type === 'Strike' ? '~~' : intraword ? '*' : '_'
      body = delimiter + inner + delimiter
    }
    // A mark that crosses this one's edge continues outside it. Where its delimiter would touch this one's (`**a*b***c*`
    // — CommonMark reads `****` as one run and shows stray asterisks), the crossing part outside is drawn plain:
    // every character stays, that piece loses its emphasis.
    let before = render(start, left, rest)
    if (/[*_~]$/.test(before) && !/\\[*_~]$/.test(before) && /^[*_~]/.test(body))
      before = render(
        start,
        left,
        rest.filter((m) => m.end <= left),
      )
    let after = render(right, end, rest)
    if (/[*_~]$/.test(body) && /^[*_~]/.test(after))
      after = render(
        right,
        end,
        rest.filter((m) => m.start >= right),
      )
    return before + body + after
  }
  return escapeLineStart(render(0, cps.length, spans))
}

// The native reader takes labels and destinations separately. Never parse our own Markdown back into UI.
function textRuns(block: HMBlock, ctx: Ctx, spans: ReadSpan[]): TextRun[] {
  const text = block.text ?? ''
  const plain = (value: string): TextRun => ({
    start: 0,
    text: value,
    href: '',
    bold: false,
    italic: false,
    code: false,
    decoration: 'none',
  })
  if (!block.annotations?.length) return text ? [plain(text)] : []
  const chars = Array.from(text)
  type Mark = {type: string; link: string; start: number; end: number}
  const events = new Map<number, {mark: Mark; open: boolean}[]>()
  function at(i: number, mark: Mark, open: boolean) {
    const list = events.get(i) ?? []
    list.push({mark, open})
    events.set(i, list)
  }
  for (const a of block.annotations) {
    if (!INLINE.has(a.type) && a.type !== 'Underline') continue
    for (const [i, from] of (a.starts ?? []).entries()) {
      const start = Math.max(0, from),
        end = Math.min(chars.length, a.ends?.[i] ?? -1)
      if (!Number.isInteger(start) || !Number.isInteger(end) || end <= start) continue
      const mark = {type: a.type, link: a.link ?? '', start, end}
      at(start, mark, true)
      at(end, mark, false)
    }
  }
  const edges = [...new Set([0, ...events.keys(), chars.length])].sort((a, b) => a - b)
  const active = new Set<Mark>(),
    result: TextRun[] = []
  let previousLink: Mark | undefined
  for (let i = 0; i + 1 < edges.length; i++) {
    const start = edges[i]!
    for (const e of events.get(start) ?? []) e.open ? active.add(e.mark) : active.delete(e.mark)
    const marks = [...active],
      has = (type: string) => marks.some((m) => m.type === type)
    const embed = marks.find((m) => m.type === 'Embed' && m.link)
    if (embed && embed.start !== start) continue // substitute the mention label once
    const link = embed || marks.find((m) => m.type === 'Link')
    const value = embed
      ? ctx.names?.[embed.link] || mentionFallback(embed.link)
      : chars.slice(start, edges[i + 1]).join('')
    const href = link ? inlineTarget(link.link, ctx.server) : ''
    const decoration =
      [has('Underline') || href ? 'underline' : '', has('Strike') ? 'line-through' : ''].filter(Boolean).join(' ') ||
      'none'
    // Only linked text needs several owners. Keep the leading plain stretch (if any)
    // together, and start a fresh owner for adjacent links even to the same address.
    const owner = href ? link : undefined
    if (owner !== previousLink) {
      if (!spans.length && result.length) spans.push({from: 0, to: result.length, href: ''})
      spans.push({from: result.length, to: result.length + 1, href})
      previousLink = owner
    } else if (spans.length) spans[spans.length - 1]!.to = result.length + 1
    result.push({start, text: value, href, bold: has('Bold'), italic: has('Italic'), code: has('Code'), decoration})
  }
  return result
}

function prose(row: DocBlock, block: HMBlock, ctx: Ctx) {
  if (ctx.markdownOnly) row.md = inlineMarkdown(block.text ?? '', block.annotations, ctx)
  else if (block.annotations?.length) row.runs = textRuns(block, ctx, row.spans)
  else row.md = block.text ?? ''
}

function mentionFallback(url: string): string {
  const ref = refFromUrl(url)
  if (!ref) return url
  const segs = ref.split('/')
  return segs.length > 1 ? segs[segs.length - 1]! : `${segs[0]!.slice(0, 8)}…`
}

function styled(text: string, marks: Span[]): string {
  if (text === '') return ''
  const sorted = [...marks].sort((a, b) => (ORDER[a.type] ?? 5) - (ORDER[b.type] ?? 5))
  const code = sorted.some((m) => m.type === 'Code')
  // Markers can't sit next to white space (CommonMark flanking): keep the run's edge spaces outside.
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)!
  const [, lead, core, trail] = m as unknown as [string, string, string, string]
  if (core === '') return text
  let body: string
  if (code) {
    const longest = Math.max(0, ...(core.match(/`+/g) ?? []).map((r) => r.length))
    const fence = '`'.repeat(longest + 1)
    const pad = /^`|`$/.test(core) ? ' ' : ''
    body = fence + pad + core + pad + fence
  } else {
    body = escapeMd(core)
  }
  for (const s of sorted.reverse()) {
    if (s.type === 'Bold') body = `**${body}**`
    else if (s.type === 'Italic') body = `_${body}_`
    else if (s.type === 'Strike') body = `~~${body}~~`
  }
  return lead + body + trail
}

/** Plain text of blocks (for summaries of embeds). */
export function plainText(nodes: HMBlockNode[], max = 240): string {
  const parts: string[] = []
  const walk = (ns: HMBlockNode[]) => {
    for (const n of ns) {
      if (parts.join(' ').length > max) return
      const t = (n.block.text ?? '').trim()
      if (t && (n.block.type === 'Paragraph' || n.block.type === 'Heading')) parts.push(t)
      walk(n.children ?? [])
    }
  }
  walk(nodes)
  const s = parts.join(' ').replace(/\s+/g, ' ').trim()
  const cps = Array.from(s)
  return cps.length > max
    ? cps
        .slice(0, max - 1)
        .join('')
        .trimEnd() + '…'
    : s
}

// ─── blocks ────────────────────────────────────────────────────────────────

function tableMarkdown(node: HMBlockNode, ctx: Ctx): string {
  const kids = node.children ?? []
  const columns = kids.filter((k) => k.block.type === 'TableColumn').map((k) => k.block.id)
  const rows = kids.filter((k) => k.block.type === 'TableRow')
  if (rows.length === 0) return ''
  const cellsOf = (row: HMBlockNode): string[] => {
    const cells = row.children ?? []
    const byCol = new Map<string, HMBlockNode>()
    for (const c of cells) if (c.block.attributes?.columnId) byCol.set(c.block.attributes.columnId, c)
    const ordered = columns.length ? columns.map((id) => byCol.get(id)) : cells
    return ordered.map((c) =>
      c
        ? inlineMarkdown((c.block.text ?? '').replace(/\n/g, ' '), c.block.annotations, ctx).replace(/\\\|/g, '\\|')
        : '',
    )
  }
  const width = Math.max(columns.length, ...rows.map((r) => (r.children ?? []).length), 1)
  const pad = (cs: string[]) => [...cs, ...Array(Math.max(0, width - cs.length)).fill('')].slice(0, width)
  const hasHeader = rows[0]!.block.attributes?.isHeader === true
  const header = hasHeader ? pad(cellsOf(rows[0]!)) : pad([]).map(() => ' ')
  const body = (hasHeader ? rows.slice(1) : rows).map((r) => pad(cellsOf(r)))
  const line = (cs: string[]) => `| ${cs.map((c) => c || ' ').join(' | ')} |`
  return [line(header), `|${header.map(() => ' --- ').join('|')}|`, ...body.map(line)].join('\n')
}

// A linear table remains readable at accessibility text sizes. Column IDs, not the
// serialization order of the row's children, associate each value with its header.
function readCells(node: HMBlockNode, ctx: Ctx): ReadCell[] {
  const children = node.children ?? []
  const columns = children.filter((c) => c.block.type === 'TableColumn').map((c) => c.block.id)
  const rows = children.filter((c) => c.block.type === 'TableRow')
  const headers: string[] = [],
    cells: ReadCell[] = []
  let bodyRow = 0
  for (const row of rows) {
    const header = row.block.attributes?.isHeader === true
    if (!header) bodyRow++
    const items = row.children ?? []
    const byId = new Map(items.map((c) => [c.block.attributes?.columnId, c]))
    const ordered = columns.length ? columns.map((id) => byId.get(id)) : items
    ordered.forEach((cell, i) => {
      const spans: ReadSpan[] = []
      const runs = cell ? textRuns(cell.block, ctx, spans) : []
      const column = `Column ${i + 1}`
      if (header)
        headers[i] = runs
          .map((r) => r.text)
          .join('')
          .trim()
      const label = header ? column : `Row ${bodyRow}, ${headers[i] || column}`
      cells.push({
        id: JSON.stringify([row.block.id, columns[i] ?? i]),
        prefix: `${label}: ${runs.length ? '' : 'Empty'}`,
        runs,
        spans,
      })
    })
  }
  return cells
}

/** The fields a query block's results load from (`attributes.query`), recorded by block id. */
export type Pending = {embeds: Map<string, string>; queries: Map<string, any>}

const LIST_CHILDREN = new Set(['Unordered', 'Ordered', 'Blockquote'])

/** Flatten a document's block tree into rows. Embeds and queries come back empty; `pending` names them. */
export function blocksToRows(content: HMBlockNode[], ctx: Ctx, pending?: Pending): DocBlock[] {
  const rows: DocBlock[] = []
  const walk = (nodes: HMBlockNode[], depth: number, childrenType: string, headingLevel: number) => {
    nodes.forEach((node, index) => {
      const b = node.block
      const at = b.attributes ?? {}
      let row: DocBlock
      switch (b.type) {
        case 'Heading':
          row = emptyBlock(b.id, 'heading', depth)
          row.level = headingLevel
          prose(row, b, ctx)
          break
        case 'Paragraph':
          // Before Slots, a list among plain siblings was stored under an empty paragraph.
          if (!(b.text ?? '') && LIST_CHILDREN.has(String(at.childrenType ?? '')) && node.children?.length) {
            walk(node.children, depth, String(at.childrenType), headingLevel)
            return
          }
          row = emptyBlock(b.id, 'text', depth)
          prose(row, b, ctx)
          break
        case 'Slot':
          // An invisible container: its children are the list, shown where the Slot sits.
          walk(node.children ?? [], depth, String(at.childrenType ?? ''), headingLevel)
          return
        case 'Code':
          row = emptyBlock(b.id, 'code', depth)
          row.md = b.text ?? ''
          row.caption = String(at.language ?? '')
          break
        case 'Math':
          row = emptyBlock(b.id, 'math', depth)
          row.md = b.text ?? ''
          break
        case 'Image':
          row = emptyBlock(b.id, 'image', depth)
          row.src = mediaUrl(ctx.server, b.link, 'L')
          row.caption = inlineMarkdown(b.text ?? '', b.annotations, ctx)
          row.title = String(at.name ?? '')
          break
        case 'Table':
          row = emptyBlock(b.id, 'table', depth)
          if (ctx.markdownOnly) row.md = tableMarkdown(node, ctx)
          else row.cells = readCells(node, ctx)
          break
        case 'Embed':
          row = emptyBlock(b.id, 'embed', depth)
          row.href = linkTarget(b.link ?? '', ctx.server)
          row.title = mentionFallback(b.link ?? '')
          row.symbol = 'symbol:document'
          if (b.link) pending?.embeds.set(b.id, b.link)
          break
        case 'Query':
          row = emptyBlock(b.id, 'query', depth)
          row.title = String(at.style ?? 'Card')
          row.columns = Math.max(1, Math.min(3, Number(at.columnCount) || 3))
          row.banner = at.banner === true || at.banner === 'true'
          if (at.query) pending?.queries.set(b.id, at.query)
          break
        case 'Button':
          row = emptyBlock(b.id, 'button', depth)
          row.title = String(at.name || b.text || 'Open')
          row.href = linkTarget(b.link ?? '', ctx.server)
          break
        case 'Video':
        case 'File':
        case 'WebEmbed': {
          row = emptyBlock(b.id, 'media', depth)
          const link = b.link ?? ''
          row.href = link.startsWith('ipfs://') ? mediaUrl(ctx.server, link) : linkTarget(link, ctx.server)
          row.title = String(at.name || b.text || (b.type === 'Video' ? 'Video' : b.type === 'File' ? 'File' : link))
          row.symbol = b.type === 'Video' ? 'symbol:play' : b.type === 'File' ? 'symbol:document' : 'symbol:link'
          row.summary = b.type === 'WebEmbed' ? link : b.type
          break
        }
        case 'TableRow':
        case 'TableColumn':
          return
        case 'Group':
          if (!(b.text ?? '').trim()) {
            walk(node.children ?? [], depth, String(at.childrenType ?? ''), headingLevel)
            return
          }
          row = emptyBlock(b.id, 'text', depth)
          prose(row, b, ctx)
          break
        default:
          // Describe unfamiliar blocks without fetching or opening their target.
          row = emptyBlock(b.id, 'unsupported', depth)
          row.title = `Unsupported block: ${b.type}`
          row.summary = b.link ?? ''
          row.md = inlineMarkdown(b.text ?? '', b.annotations, ctx)
      }
      if (childrenType === 'Unordered') row.marker = '•'
      else if (childrenType === 'Ordered') row.marker = `${index + 1}.`
      else if (childrenType === 'Blockquote') row.quote = true
      rows.push(row)
      if (b.type !== 'Table') {
        const ct = String(at.childrenType ?? 'Group')
        const kidDepth = b.type === 'Heading' && ct === 'Group' ? depth : depth + 1
        walk(node.children ?? [], kidDepth, ct, b.type === 'Heading' ? headingLevel + 1 : headingLevel)
      }
    })
  }
  walk(content, 0, '', 0)
  return rows
}

/** Inline mentions (Embed annotations) whose names the loader should fetch. */
export function mentionLinks(content: HMBlockNode[]): string[] {
  const out = new Set<string>()
  const walk = (ns: HMBlockNode[]) => {
    for (const n of ns) {
      for (const a of n.block.annotations ?? []) if (a.type === 'Embed' && a.link) out.add(a.link)
      walk(n.children ?? [])
    }
  }
  walk(content)
  return [...out]
}

/** hm ids an Embed block or a Link/Embed annotation points at (UnreferencedChildren drops these). */
export function referencedRefs(content: HMBlockNode[]): Set<string> {
  const out = new Set<string>()
  const add = (u?: string) => {
    const r = u ? refFromUrl(u) : null
    if (r) out.add(r)
  }
  const walk = (ns: HMBlockNode[]) => {
    for (const n of ns) {
      if (n.block.type === 'Embed') add(n.block.link)
      for (const a of n.block.annotations ?? []) if (a.type === 'Link' || a.type === 'Embed') add(a.link)
      walk(n.children ?? [])
    }
  }
  walk(content)
  return out
}

/** Does a Query block list this document's own children (then the child list below would repeat it)? */
export function hasQueryTargetingSelf(content: HMBlockNode[], uid: string, path: string[]): boolean {
  const self = path.join('/')
  let found = false
  const walk = (ns: HMBlockNode[]) => {
    for (const n of ns) {
      if (n.block.type === 'Query') {
        for (const inc of n.block.attributes?.query?.includes ?? []) {
          const p = String(inc.path ?? '')
            .split('/')
            .filter((s: string) => s)
            .join('/')
          if (inc.space === uid && p === self) found = true
        }
      }
      walk(n.children ?? [])
    }
  }
  walk(content)
  return found
}
