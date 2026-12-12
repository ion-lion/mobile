import {encode} from '../crypto/cbor'
import {decodeEnvelope} from './superjson'

export type ImportPost = (url: string, init: RequestInit & {exactTimeout: number}) => Promise<Response>

export function seedOrigin(server: string) {
  const url = new URL(server)
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash)
    throw new Error('Expected a server origin.')
  return url.origin
}

export function importPost(post: ImportPost, endpoint: string, body: Uint8Array) {
  return post(endpoint, {method: 'POST', redirect: 'error', exactTimeout: 15000,
    headers: {'Content-Type': 'application/cbor', Accept: 'application/json'}, body: new Uint8Array(body)})
}

export async function importAction(server: string, key: 'PrepareDocumentChange' | 'FetchPublicHTML',
    input: object, post: ImportPost) {
  const response = await importPost(post, `${seedOrigin(server)}/api/${key}`, encode(input))
  if (!response.ok) throw new Error(`${key === 'FetchPublicHTML' ? 'Web preview' : 'Could not prepare overwrite'} (HTTP ${response.status}).`)
  return decodeEnvelope(await response.json())
}
