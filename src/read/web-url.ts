function parseTrailWebUrl(value: string) {
  const match = /^(https?:\/\/)([^/?#]+)/i.exec(value)
  if (!match) return null
  const authority = match[2]!
  // URL strips empty userinfo, tolerates backslashes and replaces unpaired surrogates.
  if (authority.includes('@') || /[\s\\\u0000-\u001f\u007f\ud800-\udfff]/u.test(value)) return null
  try {
    const {hostname} = new URL(value)
    return hostname ? {scheme: match[1]!, authority, hostname} : null
  } catch {
    return null
  }
}

/** Validate an absolute trail address without replacing its spelling with URL.href. */
export function isTrailWebUrl(value: string): boolean {
  return parseTrailWebUrl(value) !== null
}

/** Only the physical frame needs an ASCII hostname. Never serialize its path, query or fragment. */
export function webFrameSrc(value: string): string {
  const parsed = parseTrailWebUrl(value)
  if (!parsed) return ''
  const {scheme, authority, hostname} = parsed
  if (!/[^\x00-\x7f]/.test(authority)) return value
  // Do not turn an escaped authority into one that passes the frame's display guard.
  if (authority.includes('%')) return ''
  const port = authority.indexOf(':') // an IDN hostname cannot be an IPv6 literal
  return scheme + hostname + value.slice(scheme.length + (port < 0 ? authority.length : port))
}
