import {encode} from '../crypto/cbor'
import {api, apiUrl} from '../read/client'
import {decodeEnvelope} from '../read/superjson'
import type {SpaceAttempt, SpaceRoot, SpaceTarget} from './create-space'

/** Read the unpinned root without following a Seed redirect or mistaking a transport failure for absence. */
export async function readSpaceRoot({server, account}: SpaceTarget): Promise<SpaceRoot> {
  const root = await api(server, 'Resource', {id: `hm://${account}`})
  if (root?.type === 'not-found') return {kind: 'absent'}
  if (root?.type === 'redirect' || root?.type === 'tombstone') return {kind: root.type}
  const document = root?.document
  if (
    root?.type === 'document' &&
    document?.account === account &&
    document.path === '' &&
    typeof document.version === 'string' &&
    document.version.length > 0
  ) {
    return {kind: 'document', version: document.version}
  }
  throw new Error('The server did not return a verifiable space root.')
}

/** Send the same signed bytes to the selected server. Never fall back to ordinary publishing. */
export async function createSpaceRootIfAbsent(attempt: SpaceAttempt): Promise<'created' | 'exists'> {
  const {account: space, server} = attempt.target
  if (attempt.blobs.length !== 3 || attempt.blobs.some((b) => !b.cid || !b.data.length)) {
    throw new Error('The signed space is incomplete.')
  }
  const body = encode({space, blobs: attempt.blobs.map(({cid, data}) => ({cid, data}))})
  const response = await fetch(apiUrl(server, 'CreateRootIfAbsent', {}), {
    method: 'POST',
    headers: {'Content-Type': 'application/cbor', Accept: 'application/json'},
    body,
    redirect: 'error',
    exactTimeout: 15000,
  } as RequestInit)
  if (!response.ok) {
    if (response.status === 404 || response.status === 501) {
      throw new Error('This server does not support creating a space from mobile yet.')
    }
    throw new Error(`The server could not create the space (${response.status}).`)
  }
  const result = decodeEnvelope(await response.json())
  if (result?.kind === 'exists') return 'exists'
  if (result?.kind === 'created' && result.version === attempt.version) return 'created'
  throw new Error('The server did not confirm the signed version.')
}
