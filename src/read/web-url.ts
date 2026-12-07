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

/** null: not a trail URL; empty: valid URL but no launch authority the frame can display. */
export function trailWebLaunch(value: string): string | null {
  const parsed = parseTrailWebUrl(value)
  if (!parsed) return null
  const {scheme, authority, hostname} = parsed
  let launchAuthority = authority
  if (/[^\x00-\x7f]|%/.test(authority)) {
    // Never decode the whole authority. Use the URL parser’s host, keeping the literal port
    // and the rest of the request. Leave mixed escaped/Unicode authorities to the OS.
    if (authority.includes('%') && /[^\x00-\x7f]/.test(authority)) return ''
    const port = authority.indexOf(':') // neither an IDN nor an escaped domain is an IPv6 literal
    launchAuthority = hostname + (port < 0 ? '' : authority.slice(port))
  }
  // Same display budget/alphabet as webDisplayable; the frame still independently checks commits.
  if (!/^[a-z0-9._:[\]-]{1,259}$/i.test(launchAuthority)) return ''
  return launchAuthority === authority ? value : scheme + launchAuthority + value.slice(scheme.length + authority.length)
}

export function webFrameSrc(value: string): string {
  return trailWebLaunch(value) ?? ''
}
