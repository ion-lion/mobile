import {SaxesParser} from 'saxes'
import {importHtml} from './import-html'
import type {MarkdownImportResult} from './import-markdown'

export const MAX_WXR_IMPORT_BYTES = 4 * 1024 * 1024
export type WxrDocument = MarkdownImportResult & {type: 'post' | 'page'; path: string[]}
export type WxrImportResult = {
  site: string
  counts: {posts: number; pages: number; authors: number}
  documents: WxrDocument[]
}

const wp = /^https?:\/\/wordpress\.org\/export\/1\.[012]\/$/
const content = 'http://purl.org/rss/1.0/modules/content/'
const slug = (s: string) =>
  s
    .normalize('NFKD')
    .toLowerCase()
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 80)
    .replace(/^-|-$/g, '')
function permalink(s: string | undefined) {
  if (!s || s.length > 4096) return
  try {
    const u = new URL(s)
    if (/^https?:$/.test(u.protocol) && !u.username && !u.password) return u
  } catch {
    /* Some exports have no usable permalink. */
  }
}

/** Parse WXR 1.0–1.2. Counts include unpublished posts/pages; only public,
 * non-password-protected records become documents. No keys, signers or I/O. */
export function importWxr(xml: string): WxrImportResult {
  if (xml.length > MAX_WXR_IMPORT_BYTES || new TextEncoder().encode(xml).length > MAX_WXR_IMPORT_BYTES)
    throw new Error('WXR imports are limited to 4 MiB.')
  const result: WxrImportResult = {site: '', counts: {posts: 0, pages: 0, authors: 0}, documents: []}
  const parser = new SaxesParser({xmlns: true})
  const stack: string[] = []
  let nodes = 0,
    items = 0,
    channels = 0,
    version = '',
    siteUrl = '',
    outputSize = 0
  let item: Record<string, string> | undefined
  let field = '',
    depth = 0,
    parts: string[] = []
  const paths = new Set<string>()
  const nextSuffix = new Map<string, number>()
  const invalid = () => {
    throw new Error('Invalid or unsupported WordPress export.')
  }
  parser.on('doctype', invalid)
  parser.on('error', invalid)
  parser.on('opentag', (tag) => {
    if (++nodes > 65536 || stack.length >= 48) throw new Error('WXR is too complex.')
    const name = !tag.uri
      ? tag.local
      : wp.test(tag.uri)
        ? `wp:${tag.local}`
        : tag.uri === content
          ? `content:${tag.local}`
          : '?'
    const parent = stack.at(-1)
    stack.push(name)
    if (stack.length === 1 && name !== 'rss') invalid()
    if (stack.length === 2 && name === 'channel' && ++channels > 1) invalid()
    if (stack[1] !== 'channel') return
    if (stack.length === 3 && name === 'wp:author') result.counts.authors++
    if (stack.length === 3 && name === 'item') {
      if (++items > 2048) throw new Error('Too many WXR items.')
      item = Object.create(null)
    }
    if (
      (stack.length === 3 && ['title', 'link', 'wp:wxr_version'].includes(name)) ||
      (stack.length === 4 &&
        parent === 'item' &&
        ['title', 'link', 'wp:post_type', 'wp:status', 'wp:post_name', 'wp:post_password', 'content:encoded'].includes(
          name,
        ))
    ) {
      field = name
      depth = stack.length
      parts = []
    }
  })
  const append = (s: string) => {
    if (field && stack.length === depth) parts.push(s)
  }
  parser.on('text', append)
  parser.on('cdata', append)
  parser.on('closetag', () => {
    if (field && stack.length === depth) {
      const value = parts.join('')
      if (item) {
        if (field in item) invalid()
        item[field] = value
      } else if (field === 'title') result.site = value.trim()
      else if (field === 'link') siteUrl = value.trim()
      else version = value.trim()
      field = ''
      parts = []
    }
    if (stack.length === 3 && stack.at(-1) === 'item' && item) {
      const record = item
      item = undefined
      const type = record['wp:post_type']?.trim()
      if (type === 'post' || type === 'page') {
        result.counts[type === 'post' ? 'posts' : 'pages']++
        if (record['wp:status']?.trim() === 'publish' && !record['wp:post_password']) {
          const title = record.title?.replace(/\s+/gu, ' ').trim()
          if (title && title.length > 512) throw new Error('WXR title exceeds 512 characters.')
          const url = permalink(record.link?.trim())
          const parts = url?.pathname.split('/').filter(Boolean) ?? []
          const segments = parts.map(slug)
          const path =
            segments.length && segments.length <= 16 && segments.every(Boolean)
              ? segments
              : [slug(record['wp:post_name'] || title || '') || `${type}-${items}`]
          const leaf = path.at(-1)!
          const original = path.join('/')
          let n = nextSuffix.get(original) ?? 2
          while (paths.has(path.join('/'))) path[path.length - 1] = `${leaf}-${n++}`
          nextSuffix.set(original, n)
          paths.add(path.join('/'))
          const converted = importHtml(record['content:encoded'] ?? '', {
            sourceTitle: title,
            finalUrl: (url ?? permalink(siteUrl))?.href,
          })
          const doc = {...converted, path, type} satisfies WxrDocument
          outputSize += JSON.stringify(doc).length
          if (outputSize > 8 * 1024 * 1024) throw new Error('Converted WXR exceeds the import limit.')
          result.documents.push(doc)
        }
      }
    }
    stack.pop()
  })
  parser.write(xml).close()
  if (channels !== 1 || !/^1\.[012]$/.test(version)) invalid()
  return result
}
