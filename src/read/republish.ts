import {encode} from '../crypto/cbor'
import {createRepublishRef} from '../crypto/ref'
import {principalFromEd25519} from '../crypto/primitives'
import {signerFor, type SecretStore} from '../identity'
import {parseSeedAddress, planSeedRead} from './address'
import {api} from './client'
import {hmUrl, refOf} from './ids'

export type DocumentAddress = {uid: string; path: readonly string[]}
const rootReserved = new Set(['api', 'assets', 'favicon.ico', 'hm', 'ipfs', '_next', 'robots.txt'])
const wirePath = ({path}: DocumentAddress) => path.length ? `/${path.join('/')}` : ''
export const documentAddress = ({uid, path}: DocumentAddress) => hmUrl(refOf(uid, [...path]))

function sameAddress(id: any, address: DocumentAddress): boolean {
  const path = id?.path ?? []
  return id?.uid === address.uid && Array.isArray(path) && path.length === address.path.length &&
    address.path.every((segment, i) => path[i] === segment)
}

export function republishDestination(parent: DocumentAddress, segment: string): DocumentAddress {
  // Keep the original segment as typed, including Unicode. Reject URL syntax and reserved root routes.
  const valid = (s: string) => !!s && s === s.trim() && s !== '.' && s !== '..' && !/[\/\\?#\u0000-\u001F\u007F]/u.test(s)
  if (!/^z[1-9A-HJ-NP-Za-km-z]+$/.test(parent.uid) || !valid(segment) || !parent.path.every(valid) ||
      (!parent.path.length && rootReserved.has(segment.toLowerCase()))) {
    throw new Error('Enter a valid final URL segment.')
  }
  return {uid: parent.uid, path: [...parent.path, segment]}
}

export async function writerCapability(server: string, signer: string, address: DocumentAddress, request = api) {
  if (address.uid === signer) return undefined
  const {capabilities} = await request(server, 'ListCapabilities', {targetId: documentAddress(address)})
  const path = wirePath(address)
  const cap = capabilities?.find((c: any) => {
    if (typeof c.id !== 'string' || !c.id || c.delegate !== signer || (c.account && c.account !== address.uid) ||
        (c.role !== 'WRITER' && c.role !== 'AGENT')) return false
    const scope = c.path || ''
    return scope === path || (!c.noRecursive && !c.isExact && (scope === '' || path.startsWith(`${scope}/`)))
  })
  if (!cap) throw new Error('This identity cannot write at that address.')
  return cap.id as string
}

async function exactResource(server: string, address: DocumentAddress, request: typeof api) {
  const result = await request(server, 'Resource', {id: documentAddress(address)})
  if (!sameAddress(result?.id, address)) throw new Error('The server did not confirm that address.')
  return result
}

function plainDocument(result: any, address: DocumentAddress) {
  const doc = result?.document
  if (result?.type !== 'document' || doc?.account !== address.uid || doc?.path !== wirePath(address)) return null
  return doc
}

function pointsAt(result: any, target: DocumentAddress): boolean {
  if (result.type !== 'redirect' || result.republish !== true) return false
  const raw = result.redirectTarget
  if (raw?.version || raw?.blockRef || Object.keys(raw?.pageParams ?? {}).length) return false
  const url = typeof raw === 'string' ? raw : raw?.id
  const plan = typeof url === 'string' ? planSeedRead(parseSeedAddress(url)) : null
  return plan?.kind === 'read' && plan.address.source.kind === 'account' &&
    (plan.address.target.kind === 'publication' || plan.address.target.kind === 'resource') &&
    !plan.address.fragment && plan.address.rawQuery === null &&
    sameAddress({uid: plan.uid, path: plan.address.target.path}, target)
}

export type RepublishResult = {status: 'published' | 'failed' | 'unconfirmed'; url: string; error: string}
const result = (status: RepublishResult['status'], error = '', url = ''): RepublishResult => ({status, error, url})

/** Check only: a missing read after a write is not proof that it is safe to post again. */
export async function verifyRepublish(server: string, destination: DocumentAddress, target: DocumentAddress, request = api) {
  try {
    if (pointsAt(await exactResource(server, destination, request), target) &&
        plainDocument(await exactResource(server, target, request), target)) {
      return result('published', '', documentAddress(destination))
    }
  } catch {}
  return result('unconfirmed', 'Could not confirm the mirror and its target. Check again before trying another write.')
}

export async function republishDocument(input: {
  server: string; account: string; source: DocumentAddress; parent: DocumentAddress; segment: string; nowMs: number
}, store: SecretStore, request = api, post = fetch): Promise<RepublishResult> {
  const {server, account, source, parent, nowMs} = input
  let destination: DocumentAddress
  let body: Uint8Array
  try {
    const signer = signerFor(store, account)
    if (!signer) throw new Error('This identity’s key is not on this device.')
    destination = republishDestination(parent, input.segment)
    if (!source.path.length || documentAddress(source) === documentAddress(destination)) {
      throw new Error('Choose a different address for this document.')
    }
    const [target, parentResource, capability] = await Promise.all([
      exactResource(server, source, request), exactResource(server, parent, request),
      writerCapability(server, account, destination, request),
    ])
    if (!plainDocument(parentResource, parent)) throw new Error('The parent must be an existing document.')
    const doc = plainDocument(target, source)
    const genesis = doc?.generationInfo?.genesis || doc?.genesis
    if (!genesis) throw new Error('The original document could not be verified.')
    if (!['PUBLIC', 'RESOURCE_VISIBILITY_PUBLIC', 1].includes(doc.visibility)) {
      throw new Error('Only a public document can be republished.')
    }
    const timestampMs = Math.round(nowMs)
    const signed = await createRepublishRef({
      space: destination.uid, path: wirePath(destination), genesis, capability,
      targetSpace: source.uid, targetPath: wirePath(source), timestampMs, generation: timestampMs,
    }, {principal: principalFromEd25519(signer.publicKey), sign: async (m) => signer.sign(m)})
    body = encode({blobs: signed.blobs})
    const current = await exactResource(server, destination, request)
    if (current.type !== 'not-found') throw new Error('That address is occupied or could not be verified as free.')
  } catch (e) {
    return result('failed', e instanceof Error ? e.message : 'The destination could not be checked.')
  }

  let response: Response | undefined
  try {
    response = await post(`${server.replace(/\/+$/, '')}/api/PublishBlobs`, {
      method: 'POST', redirect: 'error', exactTimeout: 15000,
      headers: {'Content-Type': 'application/cbor', Accept: 'application/json'}, body,
    } as RequestInit)
  } catch {
    // The request may have reached the server; verify rather than retransmit.
  }
  const checked = await verifyRepublish(server, destination, source, request)
  if (checked.status === 'published') return checked
  if (response && [400, 401, 403, 404, 409, 422].includes(response.status)) {
    let reason = ''
    try {
      const json = await response.json()
      const detail = json?.error ?? json?.json?.error
      if (typeof detail === 'string') reason = `: ${detail}`
    } catch {}
    return result('failed', `The server refused the republish (${response.status})${reason || '.'}`)
  }
  return checked
}
