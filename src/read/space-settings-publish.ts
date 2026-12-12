import {encode as cborEncode} from '../crypto/cbor'
import {principalFromEd25519, yieldCryptoTurn} from '../crypto/index'
import {createHomePublishBlobs} from '../crypto/profile'
import {signerFor, type SecretStore} from '../identity/index'
import {api, apiUrl} from './client'
import {homeHistory} from './home-history'
import {planSpaceSettings, readSpaceGeneral, readSpaceNavigation, type SpaceSettingsDraft, type SpaceSettingsHome} from './space-settings'

export type SpaceSettingsPage = {
  account: string
  server: string
  live: boolean
  error: string
  general: ReturnType<typeof readSpaceGeneral>
  navigation: ReturnType<typeof readSpaceNavigation>
}

type HomeDocument = SpaceSettingsHome & {genesis: string; version: string; generationInfo: {generation: number}}

async function requireHome(server: string, account: string): Promise<HomeDocument> {
  const resource = await api(server, 'Resource', {id: `hm://${account}`})
  const home = resource?.document
  if (resource?.type !== 'document' || home?.account !== account || home?.path !== '' || !home.version) {
    throw new Error('This space does not have an editable Home page.')
  }
  if (home.visibility && home.visibility !== 'PUBLIC' && home.visibility !== 'Public' && home.visibility !== 1) {
    throw new Error('Open Seed desktop to change settings for this Home page.')
  }
  return home
}

export async function loadSpaceSettings(server: string, account: string): Promise<SpaceSettingsPage> {
  const empty = {account, server, live: false, error: '', general: readSpaceGeneral(), navigation: readSpaceNavigation({})}
  if (!server || !account) return empty
  try {
    const home = await requireHome(server, account)
    return {...empty, live: true, general: readSpaceGeneral(home.metadata), navigation: readSpaceNavigation(home)}
  } catch (e) {
    return {...empty, error: e instanceof Error ? e.message : String(e)}
  }
}

/** Require the selected owner's local key, rebase dirty fields, and confirm on the same server. */
export async function publishSpaceSettings(
  store: SecretStore,
  server: string,
  account: string,
  owner: string,
  settings: SpaceSettingsDraft,
  nowMs: number,
) {
  const reply = {account, server, ok: false, error: ''}
  if (!account || owner !== account) return {...reply, error: 'Choose the owner identity to change these settings.'}
  const key = signerFor(store, account)
  if (!key) return {...reply, error: 'This identity is no longer on this device.'}
  try {
    const home = await requireHome(server, account)
    const plan = planSpaceSettings(home, settings)
    if (plan.conflicts.length) throw new Error('These settings changed elsewhere. Reopen Space settings to see the latest values.')
    if (!plan.ops.length) return {...reply, ok: true}
    const previous = homeHistory(home, await api(server, 'ListChanges', {targetId: `hm://${account}`}))
    await yieldCryptoTurn()
    const input = await createHomePublishBlobs(
      {account, ops: plan.ops, previous, timestampMs: Math.round(nowMs)},
      {principal: principalFromEd25519(key.publicKey), sign: async (bytes) => key.sign(bytes)},
    )
    const response = await fetch(apiUrl(server, 'PublishBlobs', {}), {
      method: 'POST',
      redirect: 'error',
      headers: {'Content-Type': 'application/cbor', Accept: 'application/json'},
      body: cborEncode({blobs: input.blobs}) as any,
      exactTimeout: 15000,
    } as RequestInit)
    if (!response.ok) throw new Error(`The server refused the settings (${response.status}). Try again.`)
    const confirmed = planSpaceSettings(await requireHome(server, account), settings)
    if (confirmed.conflicts.length || confirmed.ops.length) {
      throw new Error('The settings were sent, but the server has not confirmed them. Try again.')
    }
    return {...reply, ok: true}
  } catch (e) {
    return {...reply, error: e instanceof Error ? e.message : String(e)}
  }
}
