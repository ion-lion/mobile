// Validate only on explicit submission; typing never starts a request.
import {parseSeedAddress} from './address'
import {isUnsupportedQualifier, siteUrlParts} from './ids'
import {inputKind} from './input-kind'

// A web target is not a Seed document ref. Keep the WHATWG serialization, path, query and fragment.
function openWebAddress(input: string) {
  const invalid = {url: '', error: 'Enter an HTTP or HTTPS web address without credentials.'}
  const value = input.trim()
  if (/^hm:/i.test(value)) return {url: '', error: 'Use Open for an hm:// document link.'}
  // The same rule as Search and go's rows (input-kind.ts): words are searched, never opened as a web page.
  if (inputKind(value) === 'words') return invalid
  if (/[\x00-\x1f\x7f\\]/.test(value)) return invalid

  // Allow a bare host with a port without interpreting an arbitrary scheme as HTTPS.
  const hasScheme = /^[a-z][a-z\d+.-]*:/i.test(value)
  const hostPort = /^(?:localhost|[\w.-]+\.[\w-]+):\d+(?:[/?#]|$)/i.test(value)
  const address = hasScheme && !hostPort ? value : `https://${value}`
  // URL serialization erases empty userinfo. Reject '@' in the input authority, not in a path or query.
  const authority = /^https?:\/\/([^/?#]+)/i.exec(address)?.[1]
  if (!authority || authority.includes('@')) return invalid
  try {
    const url = new URL(address)
    if (!url.hostname || url.username || url.password) return invalid
    return {url: url.href, error: ''}
  } catch {
    return invalid
  }
}

const explicitScheme = /^[a-z][a-z0-9+.-]*:\/\//i

function parseOpenAddress(value: string, bare: boolean) {
  const parsed = parseSeedAddress(value)
  if (parsed.kind === 'invalid') return null
  if (parsed.kind === 'unsupported' && !isUnsupportedQualifier(parsed)) return null
  // A web URL is only a site candidate, not proof of registration. The loader resolves it.
  // Retain the existing non-content/file guard; never broaden external schemes or credentials.
  if (
    parsed.kind === 'web' &&
    (!new URL(parsed.origin).hostname.includes('.') || !siteUrlParts(bare ? `https://${value}` : value))
  )
    return null
  return parsed
}

/** An admissible bare Seed site target has an HTTPS lookup origin, but no scheme in its spelling. */
export function bareSiteOrigin(value: string): string | null {
  if (explicitScheme.test(value)) return null
  const address = parseOpenAddress(value, true)
  return address ? (address.kind === 'seed' ? address.source.origin : address.origin) : null
}

/** Validate an explicit address submission. Native Open remains the default. */
export function openSite(input: string, asWeb = false): {url: string; error: string} {
  if (asWeb) return openWebAddress(input)
  const invalid = {url: '', error: 'Enter a valid Seed site URL, like https://hyper.media, or an hm:// document link.'}
  const value = input.trim()
  const bare = !explicitScheme.test(value)
  if (!parseOpenAddress(value, bare)) return invalid
  // The doc route also carries uid/path refs. Mark bare hosts so they cannot be mistaken for one.
  return {url: bare ? `@site:${value}` : value, error: ''}
}
