// pkg:read — plan a portable package from the loaded HM document, not the Read screen's resolved rows.
import type {HMBlock, HMBlockNode} from './markdown'

const MEDIA = new Set(['Image', 'Video', 'File'])
const MAX_NAME_BYTES = 180 // room for collision suffixes and .md on common filesystems
const CONTROL = /[\x00-\x1f\x7f-\x9f]/
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

const str = (value: unknown): string => (typeof value === 'string' ? value : '')
const wellFormed = (s: string): string => s.replace(/[\ud800-\udfff]/gu, '\ufffd')

function takeBytes(s: string, limit: number): string {
  let result = ''
  for (const ch of s) {
    const cp = ch.codePointAt(0)!
    limit -= cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4
    if (limit < 0) break
    result += ch
  }
  return result
}

function trimName(s: string): string {
  return s.replace(/^[.\s]+|[.\s]+$/g, '')
}

function safeName(s: string): string {
  const name = trimName(
    wellFormed(s)
      .normalize('NFC')
      .replace(BIDI, '')
      .replace(/[<>:"/\\|?*\x00-\x1f\x7f-\x9f]/g, '-'),
  )
  if (!name || /^-+$/.test(name)) return ''
  // Windows also reserves these names when followed by an extension.
  return /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])\s*(?:\.|$)/i.test(name) ? `_${name}` : name
}

function localPath(name: string): string {
  return './' + encodeURIComponent(name).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
}

// JSON double quotes are also YAML double quotes. Escape YAML line separators and non-printing characters too.
function yaml(value: string): string {
  return JSON.stringify(wellFormed(value)).replace(
    /[\x7f-\x9f\u2028\u2029\ufffe\uffff]/g,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )
}

function createdAt(value: unknown): string {
  if (typeof value === 'string') {
    return /^\d{4}-\d\d-\d\d(?:T[\d:.]+(?:Z|[+-]\d\d:\d\d))?$/.test(value) && Number.isFinite(Date.parse(value))
      ? value
      : ''
  }
  if (!value || typeof value !== 'object' || !('seconds' in value) || !('nanos' in value)) return ''
  const {seconds, nanos} = value
  const s =
    typeof seconds === 'number' || (typeof seconds === 'string' && /^-?\d+$/.test(seconds)) ? Number(seconds) : NaN
  if (!Number.isSafeInteger(s) || typeof nanos !== 'number' || !Number.isInteger(nanos) || nanos < 0 || nanos >= 1e9)
    return ''
  const date = new Date(s * 1000 + Math.floor(nanos / 1e6))
  return Number.isFinite(date.getTime()) ? date.toISOString() : ''
}

function webUrl(source: string): URL | undefined {
  if (!/^https?:\/\/[^/]/i.test(source) || /\\/.test(source)) return
  try {
    const u = new URL(source)
    if (u.hostname && !u.username && !u.password) return u
  } catch {
    // A malformed URL is not a package candidate.
  }
}

const IPFS = /^ipfs:\/\/([a-z0-9]+)(?:\/[^\s?#\\]*)?(?:[?#][^\s\\]*)?$/i

function ipfsRef(source: string): RegExpExecArray | null {
  const match = IPFS.exec(source)
  if (match) {
    // Restrict gateway paths to actual descendants of the CID.
    for (const part of source
      .slice(match[1].length + 'ipfs://'.length)
      .split(/[?#]/, 1)[0]
      .split('/')) {
      try {
        const decoded = decodeURIComponent(part)
        if (decoded === '.' || decoded === '..' || CONTROL.test(decoded) || /[/\\]/.test(decoded)) return null
      } catch {
        return null
      }
    }
  }
  return match
}

function packable(block: HMBlock, source: string): boolean {
  if (ipfsRef(source)) return true
  const url = webUrl(source)
  if (!url || /^\/hm(?:\/|$)/.test(url.pathname)) return false
  // A hosted player is a reference to a web page, not the bytes of a video file.
  return (
    block.type !== 'Video' || !/(?:^|\.)(?:youtube(?:-nocookie)?\.com|youtu\.be|vimeo\.com)\.?$/i.test(url.hostname)
  )
}

function originalLink(url: string, media = false): string {
  if (!url || /^\s|\s$/.test(url) || CONTROL.test(url) || /\\/.test(url)) return ''
  if (/^https?:/i.test(url)) {
    if (!webUrl(url)) return ''
  } else if (/^ipfs:/i.test(url)) {
    if (!ipfsRef(url)) return ''
  } else if (media || (/^[^/?#]*:/.test(url) && !/^(hm:\/\/|mailto:|tel:)/i.test(url))) {
    return ''
  }
  return wellFormed(url)
    .replace(/[\s()<>|]/gu, (ch) => encodeURIComponent(ch).replace(/[()]/g, (p) => (p === '(' ? '%28' : '%29')))
    .replace(/&(?=(?:#[xX]?[\da-f]+|[a-z][a-z\d]*);)/gi, '&amp;')
}

function mediaName(block: HMBlock, source: string): string {
  const ipfs = IPFS.exec(source)
  const leaf = (ipfs ? source.split(/[?#]/, 1)[0] : webUrl(source)?.pathname)?.split('/').pop() || ipfs?.[1] || ''
  let decoded = leaf
  try {
    decoded = decodeURIComponent(leaf)
  } catch {
    /* keep malformed escapes literal */
  }
  return safeName(str(block.attributes?.name)) || safeName(decoded) || block.type
}

function textSyntax(s: string): string {
  return s
    .replace(/[\\`*_~\[\]<>!&|]/g, '\\$&')
    .replace(
      /^([ \t]*)(#{1,6}(?=\s|$)|[-+](?=\s|$)|[-=]{2,}(?=\s*$)|\d+[.)](?=\s))/gm,
      (_match, ws: string, mark: string) => ws + mark.slice(0, -1) + '\\' + mark.slice(-1),
    )
}

function label(s: string): string {
  return textSyntax(s.replace(/\s+/g, ' '))
}

function link(mdLabel: string, url: string, title = '', image = false): string {
  if (!url) return mdLabel
  const suffix = title ? ` "${title.replace(/[\r\n]/g, ' ').replace(/[\\"&]/g, '\\$&')}"` : ''
  return `${image ? '!' : ''}[${mdLabel}](${url}${suffix})`
}

function backticks(text: string, min: number): string {
  let length = min
  for (const match of text.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1)
  return '`'.repeat(length)
}

const MARKS = ['Link', 'Embed', 'Bold', 'Italic', 'Strike', 'Code']
type Mark = {start: number; end: number; type: string; url: string}

function inline(block: HMBlock): string {
  const chars = Array.from(str(block.text))
  const marks: Mark[] = []
  for (const a of Array.isArray(block.annotations) ? block.annotations : []) {
    if (!a || !Array.isArray(a.starts) || !Array.isArray(a.ends)) continue
    const type = a.type === 'Underline' ? 'Italic' : a.type // desktop's HTML conversion emits emphasis for <u>
    if (!MARKS.includes(type)) continue
    const url = str(a.link)
    for (const [i, start] of a.starts.entries()) {
      const end = a.ends[i]
      if (Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end > start && end <= chars.length) {
        marks.push({start, end, type, url})
      }
    }
  }
  marks.sort((a, b) => MARKS.indexOf(a.type) - MARKS.indexOf(b.type) || a.start - b.start || b.end - a.end)
  // Render each mark as one interval; links wrap other styles and aren't allowed inside one another.
  const render = (start: number, end: number, active: Mark[]): string => {
    const m = active.find((m) => m.start < end && m.end > start)
    if (!m) return textSyntax(chars.slice(start, end).join(''))
    let left = Math.max(start, m.start),
      right = Math.min(end, m.end)
    let rest = active.filter((other) => other !== m)
    const isLink = m.type === 'Link' || m.type === 'Embed'
    if (!isLink) {
      while (left < right && /\s/.test(chars[left])) left++
      while (right > left && /\s/.test(chars[right - 1])) right--
    }
    if (left === right) return render(start, end, rest)
    let body: string
    if (isLink) {
      const raw = chars.slice(left, right).join('')
      const inner =
        m.type === 'Embed' && (!raw.trim() || raw === '\ufffc')
          ? label(m.url)
          : render(
              left,
              right,
              rest.filter((other) => other.type !== 'Link' && other.type !== 'Embed'),
            )
      body = link(inner, originalLink(m.url))
    } else if (m.type === 'Code') {
      const raw = chars
        .slice(left, right)
        .join('')
        .replace(/\r\n?|\n/g, ' ')
      const fence = backticks(raw, 1)
      const pad = /^`|`$/.test(raw) ? ' ' : ''
      body = `${fence}${pad}${raw}${pad}${fence}`
    } else {
      const delim = m.type === 'Bold' ? '**' : m.type === 'Strike' ? '~~' : '*'
      body = delim + render(left, right, rest) + delim
      // Avoid colliding delimiter runs where another style crosses this interval.
      rest = rest.filter((other) => other.type !== m.type || other.end <= left || other.start >= right)
    }
    return render(start, left, rest) + body + render(right, end, rest)
  }
  return render(0, chars.length, marks)
}

const childrenOf = (node: HMBlockNode): HMBlockNode[] =>
  Array.isArray(node.children) ? node.children.filter((n) => n?.block) : []

function table(node: HMBlockNode): string {
  const columns = childrenOf(node).filter(({block}) => block.type === 'TableColumn')
  const rows = childrenOf(node).filter(({block}) => block.type === 'TableRow')
  if (!rows.length) return ''
  const cells = rows.map((row) => {
    const kids = childrenOf(row)
    if (!columns.length) return kids
    const byId = new Map(kids.map((n) => [n.block.attributes?.columnId, n]))
    return columns.map(({block}) => byId.get(block.id))
  })
  const width = cells.reduce((max, row) => Math.max(max, row.length), 1)
  const line = (row: (HMBlockNode | undefined)[]) =>
    '| ' +
    Array.from({length: width}, (_, i) => {
      const cell = row[i]
      return cell
        ? inline(cell.block)
            .replace(/\r\n?|\n/g, '<br>')
            .replace(/(?<!\\)\|/g, '\\|')
        : ''
    }).join(' | ') +
    ' |'
  const header = rows[0].block.attributes?.isHeader === true ? cells.shift()! : []
  return [line(header), `|${' --- |'.repeat(width)}`, ...cells.map(line)].join('\n')
}

function body(nodes: HMBlockNode[], media: (source: string) => string): string {
  const render = (node: HMBlockNode, level: number): string => {
    const b = node.block
    const at = b.attributes
    const src = str(b.link)
    const name = str(at?.name)
    const text = str(b.text)
    const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? String(value) : str(value))
    const width =
      b.type === 'Image' && typeof at?.width === 'number' && at.width > 0 && at.width <= 100
        ? `${at.width}%`
        : num(at?.width)
    let own: string
    switch (b.type) {
      case 'Heading':
        own = `${'#'.repeat(Math.min(level, 6))} ${inline(b)}`
        break
      case 'Code': {
        const fence = backticks(text, 3)
        const lang = /^[\w+#.-]+$/.test(str(at?.language)) ? str(at?.language) : 'plaintext'
        own = `${fence}${lang}\n${text}${text.endsWith('\n') ? '' : '\n'}${fence}`
        break
      }
      case 'Math':
        own = `$$${text}$$`
        break
      case 'Image':
        own = link(
          label(text || name || 'Image'),
          media(src),
          [name, width && `width=${width}`].filter(Boolean).join(' | '),
          true,
        )
        break
      case 'File':
        own = link(label(name || text || 'File'), media(src), num(at?.size) ? `size=${num(at?.size)}` : '')
        break
      case 'Video':
        own = link(label(name || text || 'Video'), media(src), width ? `width=${width}` : '', packable(b, src))
        break
      case 'WebEmbed': {
        // Desktop's tweet macro is useful for tweets; other web embeds remain ordinary links.
        const dest = originalLink(src)
        const url = webUrl(src)
        own =
          dest &&
          url &&
          /^(?:(?:www|mobile)\.)?(?:twitter\.com|x\.com)$/i.test(url.hostname) &&
          /\/status\/\d+/.test(url.pathname)
            ? `[[tweet(${dest})]]`
            : link(label(name || text || src), dest)
        break
      }
      case 'Button':
      case 'Embed':
        own = link(label(name || text || src || b.type), originalLink(src))
        break
      case 'Table':
        return table(node)
      case 'Query':
      case 'Slot':
        own = ''
        break
      default:
        own = inline(b)
    }
    const childLevel = b.type === 'Heading' ? level + 1 : level
    const kids = childrenOf(node)
      .map((child) => render(child, childLevel))
      .filter(Boolean)
    let nested: string
    switch (at?.childrenType) {
      case 'Ordered':
      case 'Unordered':
        nested = kids
          .map((item, i) => {
            const marker = at.childrenType === 'Ordered' ? `${i + 1}. ` : '* '
            return marker + item.replace(/\n([^\n])/g, `\n${' '.repeat(marker.length)}$1`)
          })
          .join('\n')
        break
      case 'Blockquote':
        nested = kids.length
          ? kids
              .join('\n\n')
              .split('\n')
              .map((line) => (line ? `> ${line}` : '>'))
              .join('\n')
          : ''
        break
      default:
        nested = kids.join('\n\n')
    }
    return [own, nested].filter(Boolean).join('\n\n')
  }
  return nodes
    .filter((n) => n?.block)
    .map((node) => render(node, 1))
    .filter(Boolean)
    .join('\n\n')
}

export function planDocumentExport(doc: {
  metadata?: Record<string, unknown>
  content?: HMBlockNode[]
  path?: string
  createTime?: unknown
}): {
  title: string
  folder: string
  markdownFilename: string
  media: {source: string; filename: string}[]
  markdown(included: ReadonlySet<string>): string
} {
  const title = str(doc.metadata?.name).trim() ? str(doc.metadata?.name) : 'Document'
  const folder = trimName(takeBytes(safeName(title), MAX_NAME_BYTES)) || 'Document'
  const markdownFilename = `${folder}.md`
  const summary = str(doc.metadata?.summary)
  const frontMatter = [
    '---',
    `title: ${yaml(title)}`,
    ...(summary.trim() ? [`summary: ${yaml(summary)}`] : []),
    `icon: ${yaml(str(doc.metadata?.icon))}`,
    `cover_image: ${yaml(str(doc.metadata?.cover))}`,
    `created_at: ${yaml(createdAt(doc.createTime))}`,
    `path: ${yaml(str(doc.path))}`,
    '---',
    '',
    '',
  ].join('\n')

  const names = new Map<string, string>()
  const key = (filename: string) => filename.normalize('NFKC').toUpperCase()
  const taken = new Set([key(markdownFilename)])
  const next = new Map<string, number>()
  const nodes = Array.isArray(doc.content) ? doc.content : []
  const collect = (nodes: HMBlockNode[]) => {
    for (const node of nodes) {
      const block = node?.block
      const source = str(block?.link)
      if (
        block &&
        MEDIA.has(block.type) &&
        !names.has(source) &&
        originalLink(source, true) &&
        packable(block, source)
      ) {
        const name = mediaName(block, source)
        const ext = /\.[a-z\d]{1,16}$/i.exec(name)?.[0] ?? ''
        const stem = ext ? name.slice(0, -ext.length) : name
        const withSuffix = (suffix: string) =>
          `${trimName(takeBytes(stem, MAX_NAME_BYTES - suffix.length - ext.length)) || 'File'}${suffix}${ext}`
        const base = withSuffix('')
        const baseKey = key(base)
        let filename = base
        let i = next.get(baseKey) ?? 2
        while (taken.has(key(filename))) filename = withSuffix(`-${i++}`)
        next.set(baseKey, i)
        taken.add(key(filename))
        names.set(source, filename)
      }
      if (block && block.type !== 'Table') collect(childrenOf(node))
    }
  }
  collect(nodes)
  return {
    title,
    folder,
    markdownFilename,
    media: Array.from(names, ([source, filename]) => ({source, filename})),
    markdown(included) {
      const content = body(nodes, (source) => {
        const filename = names.get(source)
        return filename && included.has(source) ? localPath(filename) : originalLink(source, true)
      })
      return frontMatter + (content ? `${content}\n` : '')
    },
  }
}
