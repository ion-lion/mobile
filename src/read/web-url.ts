/** Validate an absolute trail address without replacing its spelling with URL.href. */
export function isTrailWebUrl(value: string): boolean {
  const authority = /^https?:\/\/([^/?#]+)/i.exec(value)?.[1]
  // URL strips empty userinfo, tolerates backslashes and replaces unpaired surrogates.
  if (!authority || authority.includes('@') || /[\s\\\u0000-\u001f\u007f\ud800-\udfff]/u.test(value)) return false
  try {
    return !!new URL(value).hostname
  } catch {
    return false
  }
}
