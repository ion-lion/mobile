import {parseSeedAddress} from './address'

/** Presentation join key, never a URL to fetch, save, or open. An origin alone cannot identify a space. */
export function spaceMarkKey(url: string, server: string): string {
  const a = parseSeedAddress(url)
  if (a.kind !== 'seed' || a.target.kind !== 'publication' || a.target.path.length ||
      a.target.version.kind !== 'latest' || a.rawQuery !== null || a.fragment) return ''
  if (a.source.kind !== 'gateway' && a.source.kind !== 'account') return ''
  // A gateway carries its own origin; an account address requires its saved lookup context.
  const origin = a.source.origin ?? server
  try {
    const parsed = new URL(origin)
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== origin) return ''
  } catch {
    return ''
  }
  return `${origin}/hm/${a.source.uid}`
}
