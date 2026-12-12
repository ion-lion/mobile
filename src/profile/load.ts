import {createProfilePublishBlobs, principalFromEd25519, yieldCryptoTurn} from '../crypto/index'
import {encode as cborEncode} from '../crypto/cbor'
import {listKeys, signerFor, type SecretStore} from '../identity/index'
import {api} from '../read/client'
import {homeHistory, type HomeHistory} from '../read/home-history'

/** Profile metadata read from Account, scoped to the editing route and server. */
export type ProfilePage = {
  account: string
  server: string
  name: string
  summary: string
  version: string
  fresh: boolean
  error: string
}

// Keep the profile module's public helper for its callers and tests.
export const previousProfile = homeHistory
export type PreviousProfile = HomeHistory

/** Read editable metadata without treating server failures as a fresh profile. */
export async function loadProfile(store: SecretStore, server: string, account: string): Promise<ProfilePage> {
  const page: ProfilePage = {account, server, name: '', summary: '', version: '', fresh: false, error: ''}
  if (!account) return page
  const key = listKeys(store).find((k) => k.accountId === account)
  if (!key) return {...page, error: 'This identity is no longer on this device.'}
  try {
    const result = await api(server, 'Account', {id: account})
    if (result?.type === 'account-not-found') return {...page, name: key.name, fresh: true}
    if (result?.type !== 'account') throw new Error('The server returned an unreadable profile.')
    return {
      ...page,
      name: typeof result.metadata?.name === 'string' ? result.metadata.name : key.name,
      summary: typeof result.metadata?.summary === 'string' ? result.metadata.summary : '',
      version: result.id?.version ?? '',
    }
  } catch (e) {
    return {...page, error: e instanceof Error ? e.message : String(e)}
  }
}

/**
 * Publish only name/summary operations, preserving the home's content and other metadata. `signer` is the identity the
 * person chose (empty for No identity): a profile is signed only by its own identity, so any other choice signs nothing.
 */
export async function publishProfile(
  store: SecretStore,
  server: string,
  account: string,
  signer: string,
  nameInput: string,
  summaryInput: string,
  nowMs: number,
): Promise<{ok: boolean; error: string; account: string; server: string}> {
  const reply = {ok: false, error: '', account, server}
  const name = nameInput.trim()
  const summary = summaryInput.trim()
  if (!signer || signer !== account) return {...reply, error: 'Choose this identity to sign its profile.'}
  if (!name) return {...reply, error: 'Enter a display name.'}
  const key = signerFor(store, account)
  if (!key) return {...reply, error: 'This identity is no longer on this device.'}
  try {
    const resource = await api(server, 'Resource', {id: `hm://${account}`})
    let previous: PreviousProfile | undefined
    if (resource?.type === 'document') {
      if (resource.document?.account !== account || resource.document?.path !== '') {
        throw new Error('This home points to another document. Edit it from Seed desktop.')
      }
      previous = previousProfile(resource.document, await api(server, 'ListChanges', {targetId: `hm://${account}`}))
    } else if (resource?.type !== 'not-found') {
      throw new Error('The home document could not be loaded. Try again.')
    }
    await yieldCryptoTurn()
    const input = await createProfilePublishBlobs(
      {
        account,
        metadata: {name, summary},
        timestampMs: Math.round(nowMs),
        previous,
      },
      {principal: principalFromEd25519(key.publicKey), sign: async (bytes) => key.sign(bytes)},
    )
    const response: Response = await fetch(`${server.replace(/\/+$/, '')}/api/PublishBlobs`, {
      method: 'POST',
      headers: {'Content-Type': 'application/cbor', Accept: 'application/json'},
      body: cborEncode({blobs: input.blobs.map((b) => (b.cid ? {cid: b.cid, data: b.data} : {data: b.data}))}) as any,
      exactTimeout: 15000,
    } as any)
    if (!response.ok) throw new Error(`The server refused the profile (${response.status}). Try again.`)
    // Confirm using the public Account API rather than optimistically claiming the write is visible.
    const confirmed = await api(server, 'Account', {id: account})
    if (confirmed?.metadata?.name !== name || (confirmed?.metadata?.summary ?? '') !== summary) {
      throw new Error('The profile was sent, but the server has not confirmed it. Reload before saving again.')
    }
    return {...reply, ok: true}
  } catch (e) {
    return {...reply, error: e instanceof Error ? e.message : String(e)}
  }
}
