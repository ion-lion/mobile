import {keyPairFromPrivateKey} from '../../src/crypto/primitives'

export const MOUNT_OWNER = 'z6MkvDqGT54cXesYGvABpF1UapVNwjCqRcafi4Px6Thv5T3Z'
const prefix = `hm://${MOUNT_OWNER}`
const seeds = [
  ['/mount-dedicated', 'Dedicated fixture', 'mount-dedicated-key', 8],
  ['/mount-shared', 'Shared fixture', 'mount-shared-key', 9],
  ['/mount-shared-sibling', 'Shared sibling fixture', 'mount-shared-key', 9],
] as const

type Row = {path: string; title: string; key: string; listed: boolean; updates: number; deletes: number}

function seedMounts() {
  const rows = new Map<string, Row>()
  const identities = new Map<string, {name: string; accountId: string; label: string; path: string}>()
  for (const [path, title, key, seed] of seeds) {
    rows.set(path, {path, title, key, listed: true, updates: 0, deletes: 0})
    // A key-scoped update is attributed to the primary fixture row for that key.
    if (!identities.has(key)) {
      const {accountId} = keyPairFromPrivateKey(new Uint8Array(32).fill(seed))
      identities.set(key, {name: key, accountId, label: title, path})
    }
  }
  return {rows, identities, denyNextDelete: false}
}

let mounts: ReturnType<typeof seedMounts> | undefined
export function clearMounts() {
  mounts = undefined
}

export function mountRow(id: unknown) {
  return typeof id === 'string' && id.startsWith(prefix) ? mounts?.rows.get(id.slice(prefix.length)) : undefined
}

export function canReadAgent(id: unknown, account: string) {
  if (!seeds.some(([path]) => id === prefix + path)) return true
  return account === MOUNT_OWNER && mountRow(id)?.listed === true
}

export function listedMountIds(account: string) {
  if (!mounts || account !== MOUNT_OWNER) return []
  return [...mounts.rows.values()].filter((row) => row.listed).map(({path}) => prefix + path)
}

export class MountDenied extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

export function mountAction(action: Record<string, unknown>, account: string, row: Row | undefined) {
  const owned = mounts && account === MOUNT_OWNER ? mounts : undefined
  switch (action._) {
    case 'ListSigningIdentities':
      return {
        _: 'ListSigningIdentitiesResponse',
        identities: owned
          ? [...owned.identities.values()].map(({name, accountId, label}) => ({name, accountId, label}))
          : [],
      }
    case 'UpdateSigningIdentity': {
      if (!mounts) return
      const identity = typeof action.name === 'string' ? owned?.identities.get(action.name) : undefined
      if (!owned || !identity) throw new MountDenied('No such signing identity.', 404)
      if (typeof action.label !== 'string' || !action.label.trim()) throw new MountDenied('A label is required.', 400)
      identity.label = action.label
      owned.rows.get(identity.path)!.updates++
      const {name, accountId, label} = identity
      return {_: 'UpdateSigningIdentityResponse', identity: {name, accountId, label}}
    }
    case 'DeleteAgent': {
      if (!mounts) return
      if (!owned || !row?.listed) throw new MountDenied('No such mounted agent.', 404)
      if (owned.denyNextDelete) {
        owned.denyNextDelete = false
        throw new MountDenied('The mock refused to delete this mounted agent.', 403)
      }
      row.listed = false
      row.deletes++
      return {_: 'DeleteAgentResponse', agentId: action.agentId}
    }
  }
}

export async function mountControl(request: Request, path: string, headers: HeadersInit) {
  if (request.method !== 'POST') return
  const reply = (body: unknown, status = 200) => Response.json(body, {status, headers})
  if (path === '/dev/mount-reset') {
    const input = await request.json().catch(() => null)
    if (!input || Array.isArray(input) || typeof input !== 'object' || Object.keys(input).length) {
      return reply({error: 'Reset expects {}'}, 400)
    }
    mounts = seedMounts()
    return reply({ok: true})
  }
  if (path === '/dev/mount-check') {
    const input = await request.json().catch(() => null)
    const row = mounts?.rows.get(input?.path)
    if (!row || !mounts) return reply({error: 'Unknown mount fixture path'}, 404)
    const {path, key, listed, updates, deletes} = row
    const actual = {path, label: mounts.identities.get(key)!.label, listed, updates, deletes}
    const ok = Object.entries(actual).every(([k, v]) => input[k] === v)
    return reply({ok, actual}, ok ? 200 : 409)
  }
  if (path === '/dev/mount-deny-next-delete') {
    if (!mounts) return reply({error: 'Mount fixture is disabled'}, 409)
    mounts.denyNextDelete = true
    return reply({ok: true})
  }
}
