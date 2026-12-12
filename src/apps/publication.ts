import {CID} from 'multiformats/cid'
import {createChange, createChangeOps, createVersionRef, principalFromEd25519, yieldCryptoTurn} from '../crypto/index'
import {encode} from '../crypto/cbor'
import {signerFor, type SecretStore} from '../identity/index'
import {api} from '../read/client'
import {parseSeedAddress} from '../read/address'

const denied = 'Your account cannot write here'
const conflict = 'Choose a different name'
const appType = 'hm://hyper.media/app'
const uncertain = 'Publication is unconfirmed. Check the directory before trying again.'

type Destination = {
  configuredServer: string // Me setting, never an address supplied by the document or app
  readServer: string
  signerUid: string
  spaceUid: string
  parentPath: string // decoded reader path, e.g. "projects/mobile" or "" at the home
}
export type CreateAppInput = Destination & {name: string; description: string; runtimeUrl: string; nowMs: number}

function safeContext(d: Destination) {
  if (!d.configuredServer || d.configuredServer !== d.readServer) throw new Error(denied)
  const gateway = new URL(d.configuredServer)
  if (!['https:', 'http:'].includes(gateway.protocol) || gateway.origin !== d.configuredServer) throw new Error(denied)
  const parts = d.parentPath === '' ? [] : d.parentPath.split('/')
  if (parts.some((p) => !p || p.startsWith(':') || p === '.' || p === '..' || /[\\/?#%\x00-\x1f\x7f]/.test(p)))
    throw new Error(denied)
  const id = hmId(d.spaceUid, parts)
  const parsed = parseSeedAddress(id)
  if (
    parsed.kind !== 'seed' ||
    parsed.source.kind !== 'account' ||
    parsed.source.uid !== d.spaceUid ||
    !['publication', 'resource'].includes(parsed.target.kind)
  )
    throw new Error(denied)
  return parts
}

function hmId(uid: string, parts: string[]) {
  return `hm://${uid}${parts.map((p) => '/' + encodeURIComponent(p)).join('')}`
}
const apiPath = (parts: string[]) => (parts.length ? '/' + parts.join('/') : '')

function appSlug(name: string) {
  // Desktop's pathNameify, including its fallback for names without ASCII slug characters.
  return (
    name
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^[-_]+|[-_]+$/g, '') || 'untitled'
  )
}

function runtimeBase(input: string) {
  try {
    const url = new URL(input.trim())
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && !/[?#]/.test(url.href)) {
      return url.href.replace(/\/+$/, '')
    }
  } catch {}
  throw new Error('Enter an HTTP or HTTPS runtime URL without credentials, query or fragment.')
}

// ListCapabilities?targetId=hm://… returns grants applicable to that path, including inherited ones.
// Check the principal, space and path locally too. An exact grant on a parent cannot create a child.
async function capability(d: Destination, parts: string[], forChildMenu: boolean): Promise<string | undefined> {
  if (d.signerUid === d.spaceUid) return undefined
  const {capabilities} = await api(d.configuredServer, 'ListCapabilities', {targetId: hmId(d.spaceUid, parts)})
  const target = apiPath(parts)
  if (!Array.isArray(capabilities)) throw new Error('The server could not confirm write access.')
  for (const c of capabilities) {
    if (
      !c ||
      c.delegate !== d.signerUid ||
      (c.account || c.issuer) !== d.spaceUid ||
      c.role !== 'WRITER' ||
      typeof c.path !== 'string' ||
      typeof c.id !== 'string'
    )
      continue
    const exact = c.isExact === true || c.noRecursive === true
    if (
      (c.isExact !== undefined && typeof c.isExact !== 'boolean') ||
      (c.noRecursive !== undefined && typeof c.noRecursive !== 'boolean')
    )
      continue
    if (exact ? forChildMenu || c.path !== target : c.path !== target && !target.startsWith(c.path + '/')) continue
    try {
      CID.parse(c.id)
      return c.id
    } catch {}
  }
  throw new Error(denied)
}

async function requireParent(d: Destination, parts: string[]) {
  const r = await api(d.configuredServer, 'Resource', {id: hmId(d.spaceUid, parts)})
  if (
    r?.type !== 'document' ||
    r.document?.account !== d.spaceUid ||
    r.document.path !== apiPath(parts) ||
    !r.document.version
  )
    throw new Error('Open a live parent document before creating an app.')
  if (r.document.visibility && !['PUBLIC', 'RESOURCE_VISIBILITY_PUBLIC', 1].includes(r.document.visibility)) {
    throw new Error('Create apps only under public documents.')
  }
}

function localSigner(store: SecretStore, uid: string) {
  // A malformed keychain entry may throw a codec error. Never return its details to the form.
  try {
    const key = uid && signerFor(store, uid)
    if (key) return key
  } catch {}
  throw new Error(denied)
}

async function checkLocal(store: SecretStore, d: Destination) {
  const parts = safeContext(d)
  localSigner(store, d.signerUid)
  await requireParent(d, parts)
  return parts
}
const message = (error: unknown) =>
  error instanceof Error ? error.message : 'The publication gateway could not be reached.'

export async function appCreateAccess(store: SecretStore, d: Destination) {
  try {
    const parts = await checkLocal(store, d)
    await capability(d, parts, true)
    return {writable: true, error: ''}
  } catch (e) {
    return {writable: false, error: message(e)}
  }
}

// Same-process double submits cannot race each other between the collision check and PublishBlobs.
const publishing = new Set<string>()
export async function createApp(store: SecretStore, d: CreateAppInput) {
  const failure = (error: string) => ({ok: false, error, address: '', version: ''})
  let lock = ''
  let sent = false
  try {
    const parent = safeContext(d)
    const name = d.name.trim()
    if (!name) throw new Error('Enter an app name.')
    const metadata = {name, summary: d.description.trim(), type: appType, appEnvironmentUrl: runtimeBase(d.runtimeUrl)}
    const path = [...parent, appSlug(name)]
    const address = hmId(d.spaceUid, path)
    const timestampMs = Math.round(d.nowMs)
    if (!Number.isSafeInteger(timestampMs) || timestampMs <= 0) throw new Error('Invalid publication time.')
    if (publishing.has(address)) throw new Error('This app is already being created.')
    publishing.add(address)
    lock = address
    if (!d.signerUid) throw new Error(denied)
    await requireParent(d, parent)
    const grant = await capability(d, path, false)
    const existing = await api(d.configuredServer, 'Resource', {id: address})
    if (['document', 'redirect', 'tombstone', 'comment', 'contact'].includes(existing?.type)) throw new Error(conflict)
    if (existing?.type !== 'not-found') throw new Error('The server could not check whether this name is available.')
    await yieldCryptoTurn()
    const key = localSigner(store, d.signerUid)
    const signer = {principal: principalFromEd25519(key.publicKey), sign: async (bytes: Uint8Array) => key.sign(bytes)}
    const {unsignedBytes} = createChangeOps({
      timestampMs,
      ops: [{type: 'SetAttributes', attrs: Object.entries(metadata).map(([k, value]) => ({key: [k], value}))}],
    })
    const change = await createChange(unsignedBytes, signer)
    const version = change.cid.toString() // A new non-home document's first content Change is its genesis.
    const ref = await createVersionRef(
      {
        space: d.spaceUid,
        path: apiPath(path),
        generation: timestampMs,
        genesis: version,
        version,
        timestampMs,
        capability: grant,
      },
      signer,
    )
    sent = true
    const response = await fetch(`${d.configuredServer}/api/PublishBlobs`, {
      method: 'POST',
      redirect: 'error',
      exactTimeout: 15000,
      headers: {'Content-Type': 'application/cbor', Accept: 'application/json'},
      body: encode({blobs: [{cid: version, data: change.bytes}, ...ref.blobs]}),
    } as RequestInit)
    if ([401, 403].includes(response.status)) return failure(denied)
    if (response.status === 409) return failure(conflict)
    if (!response.ok)
      return failure(`The server refused publication (${response.status}). Check the directory before retrying.`)
    const result = await api(d.configuredServer, 'Resource', {id: address})
    const doc = result?.document
    if (
      result?.type !== 'document' ||
      doc?.account !== d.spaceUid ||
      doc.path !== apiPath(path) ||
      doc.genesis !== version ||
      doc.version !== version ||
      Object.entries(metadata).some(([k, v]) => (doc.metadata?.[k] ?? (k === 'summary' ? '' : null)) !== v)
    ) {
      return failure(uncertain)
    }
    return {ok: true, error: '', address, version}
  } catch (e) {
    return failure(sent ? uncertain : message(e))
  } finally {
    if (lock) publishing.delete(lock)
  }
}
