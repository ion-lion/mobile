import {childSlug} from './create-document'
import {importAction, type ImportPost} from './import-api'
import {importHtml} from './import-html'
import type {ImportSource} from './import-session'

function webUrl(raw: unknown) {
  if (typeof raw !== 'string' || raw.length > 4096 || /[\p{Cc}\\]/u.test(raw) || !/^https?:\/\//i.test(raw.trim()))
    throw new Error('Enter a public HTTP or HTTPS URL.')
  let url: URL
  try { url = new URL(raw.trim()) } catch { throw new Error('Enter a public HTTP or HTTPS URL.') }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port || url.href.length > 4096)
    throw new Error('Enter a public HTTP or HTTPS URL.')
  url.hash = ''
  return url
}

/** Only Seed fetches the URL. The app never visits or renders the external page. */
export async function prepareWebImport(server: string, input: string, post: ImportPost = fetch): Promise<ImportSource> {
  const requested = webUrl(input)
  const result = await importAction(server, 'FetchPublicHTML', {url: requested.href}, post)
  if (typeof result?.html !== 'string') throw new Error('The server did not return a web preview.')
  const final = webUrl(result.finalUrl)
  const {title, blocks, warnings} = importHtml(result.html, {finalUrl: final.href, filename: final.hostname})
  if (!blocks.length) throw new Error('No importable content was found on this page.')
  const slug = childSlug(title).slice(0, 80).replace(/[-_]+$/, '') || 'web-page'
  return {source: 'web', sourceName: final.href, candidates: [{title, path: [slug], blocks, warnings}], skipped: 0}
}
