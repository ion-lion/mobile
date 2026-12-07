import {parseSeedAddress} from '../read/address'

const PREFIX = {seed: 'Seed page: ', web: 'Web page: '} as const
const MAX_CONTEXT_LINE_BYTES = 2 * 1024 // Agent server's limit for each context line.

function disclosedUrl(kind: keyof typeof PREFIX, url: string): string | null {
  if (/[\x00-\x1f\x7f]/.test(url)) return null
  if (kind === 'seed') {
    // The draft owner validates the block/range against the rendered version. Recheck the
    // reference's shape at the signing boundary: no latest, panels, extra query data or subtree.
    const address = parseSeedAddress(url)
    if (
      address.kind !== 'seed' ||
      address.source.kind !== 'account' ||
      address.target.kind !== 'publication' ||
      address.target.version.kind !== 'pinned' ||
      address.query.length !== 1 ||
      address.fragment?.kind === 'subtree' ||
      (address.fragment?.kind === 'range' && address.fragment.start === address.fragment.end)
    ) return null
    return url
  }
  try {
    if (!/^https?:\/\//i.test(url)) return null
    const parsed = new URL(url)
    return `${parsed.origin}${parsed.pathname}`
  } catch {
    return null
  }
}

/** Convert the local draft descriptor to the same separate MessageSession part desktop uses. */
export function pageContextPart(serialized: string): {type: 'context'; lines: string[]} | undefined {
  if (!serialized) return
  let value: unknown
  try {
    value = JSON.parse(serialized)
  } catch {
    // Invalid context is never silently dropped: the user can explicitly remove the chip.
  }
  if (
    value && typeof value === 'object' && 'kind' in value && 'url' in value &&
    (value.kind === 'seed' || value.kind === 'web') && typeof value.url === 'string'
  ) {
    const url = disclosedUrl(value.kind, value.url)
    if (url) {
      const line = PREFIX[value.kind] + url
      if (new TextEncoder().encode(line).byteLength <= MAX_CONTEXT_LINE_BYTES) return {type: 'context', lines: [line]}
    }
  }
  throw new Error('This page context can’t be sent. Remove it to send your question without context.')
}

/** Only the page-reference format gets Page context Info; other desktop context stays generic. */
export function pageContextInfo(lines: unknown): string {
  if (!Array.isArray(lines) || lines.length !== 1 || typeof lines[0] !== 'string') return ''
  const line = lines[0]
  for (const kind of ['seed', 'web'] as const) {
    const prefix = PREFIX[kind]
    if (!line.startsWith(prefix)) continue
    const url = line.slice(prefix.length)
    if (disclosedUrl(kind, url) === url) return url
  }
  return ''
}
