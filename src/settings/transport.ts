import {CID} from 'multiformats/cid'
import {createChange, createChangeOps, createVersionRef, principalFromEd25519, wireTimestamp} from '../crypto/index'
import {decode, strictEncode} from '../crypto/vendor/codecs.js'
import {signerFor, type SecretStore, type Signer} from '../identity'
import {parseSeedAddress} from '../read/address'
import {apiUrl} from '../read/client'
import {decodeEnvelope} from '../read/superjson'
import type {ConfigScalar, Declarations} from './declarations'

const CBOR = 'application/cbor'
const HM = 'hm://hyper.media/'
const MAX_PATCH_BYTES = 64 * 1024
const MAX_KEYS = 128
const STALE = 'The settings, account, or document changed. Reload before saving.'
const OWNER = 'These settings require the space owner’s local key.'
const TARGET = 'There is no verified settings server for this document.'
const NOT_RUNNING = 'Could not verify an active run for this document and account.'
const RUNTIME_READ = 'Could not verify the private settings on this server.'
const PRIVATE_REFUSED = 'The app server refused the private update. It may not support private settings updates.'
const PRIVATE_UNCONFIRMED = 'The private update was not confirmed. Reload settings before trying again.'
const PUBLIC_READ = 'Could not verify the document history or visibility.'
const PUBLIC_REFUSED = 'The server refused the public settings update.'
const PUBLIC_UNCONFIRMED = 'The public update was not confirmed. Reload the document before trying again.'
const INVALID_PATCH = 'The settings patch contains an unsupported field or value.'

// Only fixed messages may cross into form/UI state, not server bodies, URLs or errors from codecs.
class SettingsError extends Error {}
function ensure(ok: unknown, message: string): asserts ok {
  if (!ok) throw new SettingsError(message)
}
function sanitize(error: unknown, fallback: string): never {
  throw error instanceof SettingsError ? error : new SettingsError(fallback)
}
const own = (object: object, key: string) => Object.prototype.hasOwnProperty.call(object, key)
function isMap(value: unknown): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  )
}
function keyName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 128 &&
    !/[\x00-\x1f\x7f]/.test(value) &&
    !(value in Object.prototype) &&
    value !== 'prototype'
  )
}

/** Never repair an ambiguous URL into a different target. Permit cleartext only to literal loopback. */
function safeBase(input: unknown): string {
  ensure(typeof input === 'string' && input.length <= 2048 && !/[\s\x00-\x1f\x7f\\@?#]/.test(input), TARGET)
  const parts = /^(https?):\/\/([A-Za-z0-9.:[\]-]+)(\/[^?#]*)?$/.exec(input)
  ensure(parts && !parts[2]!.endsWith(':'), TARGET)
  const path = parts[3] ?? ''
  // Do not accept path normalization by URL, native fetch, or a proxy for a security-sensitive target.
  ensure(
    !path.includes('//') &&
      path.split('/').every((part) => part !== '.' && part !== '..') &&
      !/%(?![\da-f]{2})|%(?:2e|2f|5c|25|0[\da-f]|1[\da-f]|7f)/i.test(path),
    TARGET,
  )
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw new SettingsError(TARGET)
  }
  ensure(!url.username && !url.password && !url.search && !url.hash && url.pathname === (path || '/'), TARGET)
  ensure(
    url.protocol === 'https:' ||
      (url.protocol === 'http:' && /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(parts[2]!)),
    TARGET,
  )
  return `${url.origin}${path.replace(/\/$/, '')}`
}

/** Gateway projections are not signature proofs. Sign only using the Seed server the person
 * explicitly selected; a reader link cannot promote its own gateway into that trust boundary. */
export function trustedSettingsServer(reader: string, configured: string): boolean {
  try {
    return safeBase(reader) === safeBase(configured)
  } catch {
    return false
  }
}

/** Only an error created in this transport can contribute text to a save result. */
export function saveFailureMessage(error: unknown, fallback: string): string {
  return error instanceof SettingsError ? error.message : fallback
}

/** Use only the already-verified host metadata. Match desktop's app URL then legacy agent URL
 * precedence, but never consult the space site, a viewer default, or a discovered server alias. */
export function runtimeDestination(kind: Declarations['kind'], document: unknown): string {
  try {
    if (kind !== 'app' && kind !== 'agent') return ''
    if (!isMap(document) || !isMap(document.metadata) || document.metadata.type !== HM + kind) return ''
    const {appEnvironmentUrl, agentServerUrl} = document.metadata
    if (appEnvironmentUrl !== undefined && appEnvironmentUrl !== '') return safeBase(appEnvironmentUrl)
    return agentServerUrl === undefined || agentServerUrl === '' ? '' : safeBase(agentServerUrl)
  } catch {
    return ''
  }
}

function ownerPath(account: string, hostId: string): string {
  ensure(typeof hostId === 'string' && hostId.length <= 4096, OWNER)
  const a = parseSeedAddress(hostId)
  ensure(
    a.kind === 'seed' &&
      a.source.kind === 'account' &&
      a.source.uid === account &&
      !a.fragment &&
      !a.query.length &&
      (a.target.kind === 'publication' || a.target.kind === 'resource'),
    OWNER,
  )
  ensure(hostId === 'hm://' + [account, ...a.target.path.map(encodeURIComponent)].join('/'), OWNER)
  return a.target.path.length ? '/' + a.target.path.join('/') : ''
}

function ownerKey(store: SecretStore, account: string): Signer {
  const signer = signerFor(store, account)
  ensure(signer, OWNER)
  return signer
}

type Authority = {store: SecretStore; account: string; hostId: string; now: number}
type Runtime = Authority & {destination: string; isCurrent?: () => boolean}
type Save = {patch: Readonly<Record<string, ConfigScalar>>; isCurrent: () => boolean}

function authorize(input: Authority, isCurrent?: () => boolean) {
  // Reread the actual local key, not merely the account selector or an earlier signer object.
  const signer = ownerKey(input.store, input.account)
  ensure(!isCurrent || isCurrent() === true, STALE)
  return signer
}

function snapshotPatch(patch: unknown, isPrivate: boolean): [string, ConfigScalar][] {
  ensure(isMap(patch), INVALID_PATCH)
  const entries = Object.entries(patch)
  ensure(entries.length > 0 && entries.length <= MAX_KEYS, INVALID_PATCH)
  let textSize = 0
  for (const [key, value] of entries) {
    ensure(
      keyName(key) &&
        (isPrivate || (!key.includes('.') && !key.startsWith('$'))) &&
        ((typeof value === 'string' && (!isPrivate || value.length > 0)) ||
          typeof value === 'boolean' ||
          (typeof value === 'number' && Number.isFinite(value)) ||
          (!isPrivate && value === null)),
      INVALID_PATCH,
    )
    textSize += key.length + (typeof value === 'string' ? value.length : 0)
    ensure(textSize <= MAX_PATCH_BYTES, INVALID_PATCH)
  }
  return entries as [string, ConfigScalar][]
}

function request(url: string, accept: string, limit: number, body?: Uint8Array): Promise<Response> {
  // Exact's pinned native TS prelude forwards redirect mode. The native executor rejects a
  // 30x before opening any next hop; Exact's bundle compatibility rejects older preludes that ignore it.
  return fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: body ? {'Content-Type': CBOR, Accept: accept} : {Accept: accept},
    ...(body ? {body} : {}),
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    exactTimeout: 10_000,
    exactIndependentHttp: {maxResponseBytes: limit},
  } as RequestInit)
}

async function responseBytes(response: Response, limit: number, error: string) {
  ensure(response.ok && !response.redirected && Number(response.headers.get('content-length') || 0) <= limit, error)
  const bytes = new Uint8Array(await response.arrayBuffer())
  ensure(bytes.length <= limit, error)
  return bytes
}

function runtimeEndpoint(destination: string) {
  const base = safeBase(destination)
  // Desktop's canonical gateway API prefixes append /message; legacy servers use /api/message.
  // The wire service supports /agents/api/message too, so keep any explicitly named path prefix.
  return base + (base.endsWith('/hm/api/apps') || base.endsWith('/hm/api/agents') ? '/message' : '/api/message')
}

type RuntimeAction =
  | {_: 'GetAppRun' | 'CheckAppRun' | 'StopApp'; appId: string}
  | {_: 'RunApp'; appId: string; privateConfig: Record<string, ConfigScalar>}
  | {_: 'UpdateAppPrivateConfig'; appId: string; privateConfig: Record<string, ConfigScalar>}

function signedAction(key: Signer, action: RuntimeAction, now: number) {
  const ts = wireTimestamp(now)
  ensure(Number.isSafeInteger(ts), RUNTIME_READ)
  const principal = principalFromEd25519(key.publicKey)
  // The Apps runtime protocol at Seed d96bb5c uses the literal 'AgentsAction', protocol 4,
  // identical signer/account principal for the owner, and a Unix-millisecond action timestamp.
  const envelope = {
    type: 'AgentsAction',
    protocol: 4,
    signer: principal,
    account: principal,
    action: {...action, ts},
    sig: new Uint8Array(64),
  }
  const unsigned = strictEncode(envelope)
  try {
    envelope.sig.set(key.sign(unsigned))
    const body = strictEncode(envelope)
    if (body.length <= MAX_PATCH_BYTES) return body
    body.fill(0)
    throw new SettingsError(INVALID_PATCH)
  } finally {
    unsigned.fill(0)
  }
}

const RUNTIME_LIMIT = 128 * 1024
const millis = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

async function cborResult(response: Response, error: string): Promise<unknown> {
  ensure(
    response.status === 200 && response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === CBOR,
    error,
  )
  const bytes = await responseBytes(response, RUNTIME_LIMIT, error)
  try {
    return decode(bytes)
  } finally {
    bytes.fill(0)
  }
}

function verifiedRun(run: unknown, account: string, hostId: string, error: string) {
  ensure(
    isMap(run) && Object.keys(run).length === 6 && run.appId === hostId && run.spaceUid === account &&
      run.startedBy === account && millis(run.createdAt) && millis(run.updatedAt) && run.updatedAt >= run.createdAt,
    error === RUNTIME_READ ? NOT_RUNNING : error,
  )
  const keys = run.privateConfigKeys
  ensure(Array.isArray(keys) && keys.length <= 1024 && keys.every(keyName) && new Set(keys).size === keys.length, error)
  return {keys: keys.slice() as string[], createdAt: run.createdAt, updatedAt: run.updatedAt}
}

async function runResponse(response: Response, account: string, hostId: string, error: string) {
  const result = await cborResult(response, error)
  ensure(isMap(result) && Object.keys(result).length === 2 && result._ === 'AppRunResponse', error)
  return verifiedRun(result.run, account, hostId, error)
}

async function readRun(input: Runtime, endpoint: string) {
  const key = authorize(input, input.isCurrent)
  const body = signedAction(key, {_: 'GetAppRun', appId: input.hostId}, input.now)
  try {
    const response = await request(endpoint, CBOR, RUNTIME_LIMIT, body)
    const run = await runResponse(response, input.account, input.hostId, RUNTIME_READ)
    ensure(!input.isCurrent || input.isCurrent() === true, STALE)
    return run
  } finally {
    body.fill(0)
  }
}

/** Signed read of a running host. Unverified, stopped, or other-account runs are errors, not empty config. */
export async function getPrivateKeys(input: Runtime): Promise<string[]> {
  try {
    const args = {...input}
    ownerPath(args.account, args.hostId)
    return (await readRun(args, runtimeEndpoint(args.destination))).keys
  } catch (error) {
    sanitize(error, RUNTIME_READ)
  }
}

/** Only a key patch against an already-running host. Never retry, restart, mount, or change destination. */
export async function updatePrivate(input: Runtime & Save): Promise<string[]> {
  let sent = false
  try {
    const args = {...input}
    ensure(typeof args.isCurrent === 'function', STALE)
    ownerPath(args.account, args.hostId)
    const endpoint = runtimeEndpoint(args.destination)
    const entries = snapshotPatch(args.patch, true)
    const run = await readRun(args, endpoint)
    const key = ownerKey(args.store, args.account)
    const body = signedAction(
      key,
      {_: 'UpdateAppPrivateConfig', appId: args.hostId, privateConfig: Object.fromEntries(entries)},
      args.now,
    )
    try {
      ensure(args.isCurrent() === true, STALE)
      sent = true
      const response = await request(endpoint, CBOR, RUNTIME_LIMIT, body)
      // Do not decode an error response: old servers and validation errors can quote the request.
      ensure(response.ok, response.status === 409 ? PRIVATE_UNCONFIRMED : PRIVATE_REFUSED)
      const updated = await runResponse(response, args.account, args.hostId, PRIVATE_UNCONFIRMED)
      ensure(updated.createdAt === run.createdAt && updated.updatedAt >= run.updatedAt, PRIVATE_UNCONFIRMED)
      const expectedKeys = new Set([...run.keys, ...entries.map(([name]) => name)])
      ensure(
        updated.keys.length === expectedKeys.size && updated.keys.every((name) => expectedKeys.has(name)),
        PRIVATE_UNCONFIRMED,
      )
      return updated.keys
    } finally {
      body.fill(0)
    }
  } catch (error) {
    sanitize(error, sent ? PRIVATE_UNCONFIRMED : RUNTIME_READ)
  }
}

const HOST_CHECK = 'Could not verify whether this server can host the app.'
const HOST_DENIED = 'This server did not allow hosting for this app and account.'
const HOST_UNCONFIRMED = 'The hosting change was not confirmed. Check the server before trying again.'
const ADVERTISEMENT = 'Could not verify the hosting server advertised by this space.'

function hostingBase(input: unknown): string {
  const base = safeBase(input)
  const host = new URL(base).hostname
  // Reject malformed DNS names and numeric IPv4 aliases that URL would silently rewrite.
  const literal = /^https?:\/\/(\[[^\]]+\]|[^/:]+)/.exec(input as string)?.[1]?.toLowerCase()
  ensure(literal === host && (host.startsWith('[') || (host.length <= 253 && host.split('.').every(
    label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label),
  ))), TARGET)
  return base
}

/** A bare hostname denotes the canonical Apps API; an explicit URL is the exact server base. */
export function normalizeHostingServer(input: string): string {
  try {
    const text = input.trim()
    if (/^https?:\/\//.test(text)) return hostingBase(text)
    if (!/^(?:[a-z\d.-]+|\[[a-f\d:]+\])(?::\d+)?$/i.test(text)) return ''
    const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(text)
    return hostingBase(`${local ? 'http' : 'https'}://${text}/hm/api/apps`)
  } catch {
    return ''
  }
}

/** Discovery is unsigned. Never turn a read/validation failure into a suggestion to use a default server. */
export async function advertisedHostingServer(server: string, account: string): Promise<string> {
  try {
    const root = `hm://${account}`
    ensure(ownerPath(account, root) === '', ADVERTISEMENT)
    const resource = await publicRead(hostingBase(server), 'Resource', {id: root}, 512 * 1024)
    ensure(isMap(resource), ADVERTISEMENT)
    if (resource.id !== undefined) checkResourceId(resource.id, root, account, '', ADVERTISEMENT)
    if (resource.type === 'not-found') return ''
    const doc = resource.document
    ensure(resource.type === 'document' && isMap(doc) && doc.account === account && doc.path === '' && isMap(doc.metadata), ADVERTISEMENT)
    const site = doc.metadata.siteUrl
    if (site == null || site === '') return ''
    const response = await request(hostingBase(site) + '/hm/api/config', 'application/json', 64 * 1024)
    if (response.status === 404 && !response.redirected) return ''
    ensure(response.status === 200 && response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json', ADVERTISEMENT)
    const bytes = await responseBytes(response, 64 * 1024, ADVERTISEMENT)
    const config: unknown = JSON.parse(new TextDecoder().decode(bytes))
    ensure(isMap(config), ADVERTISEMENT)
    const named = config.appEnvironmentUrl
    const base = named == null || named === '' ? config.agentServerUrl : named
    return base == null || base === '' ? '' : hostingBase(base)
  } catch {
    throw new SettingsError(ADVERTISEMENT)
  }
}

async function hostingAction(input: Runtime, action: RuntimeAction, error: string) {
  ownerPath(input.account, input.hostId)
  const endpoint = runtimeEndpoint(hostingBase(input.destination))
  const key = authorize(input, input.isCurrent)
  const body = signedAction(key, action, input.now)
  try {
    const response = await request(endpoint, CBOR, RUNTIME_LIMIT, body)
    const result = await cborResult(response, error)
    ensure(!input.isCurrent || input.isCurrent() === true, STALE)
    return result
  } finally {
    body.fill(0)
  }
}

/** Never promote an unsupported or malformed check to permission, or display server-provided reasons. */
export async function checkHosting(input: Runtime): Promise<{allowed: boolean; running: boolean; keys: string[]; reason: string}> {
  try {
    const args = {...input}
    const result = await hostingAction(args, {_: 'CheckAppRun', appId: args.hostId}, HOST_CHECK)
    ensure(isMap(result) && result._ === 'AppRunCheckResponse' && typeof result.allowed === 'boolean' &&
      Object.keys(result).every(k => ['_', 'allowed', 'run', 'reason'].includes(k)) &&
      (result.reason === undefined || typeof result.reason === 'string'), HOST_CHECK)
    const run = result.run === null ? null : verifiedRun(result.run, args.account, args.hostId, HOST_CHECK)
    return {allowed: result.allowed, running: !!run, keys: run?.keys ?? [], reason: result.allowed ? '' : HOST_DENIED}
  } catch (error) {
    sanitize(error, HOST_CHECK)
  }
}

async function writeAppRun(input: Runtime & Save, updating: boolean): Promise<void> {
  let sending = false
  try {
    const args = {...input}
    ensure(typeof args.isCurrent === 'function', STALE)
    ownerPath(args.account, args.hostId)
    const empty = !updating && isMap(args.patch) && Object.keys(args.patch).length === 0
    const entries = empty ? [] : snapshotPatch(args.patch, true)
    const before = updating ? await readRun(args, runtimeEndpoint(hostingBase(args.destination))) : null
    if (!updating) {
      const check = await checkHosting(args)
      ensure(check.allowed, HOST_DENIED)
      ensure(!check.running, 'This app is already running. Reload before changing it.')
    }
    sending = true
    const result = await hostingAction(args, {_: 'RunApp', appId: args.hostId, privateConfig: Object.fromEntries(entries)}, HOST_UNCONFIRMED)
    ensure(isMap(result) && result._ === 'AppRunResponse' && Object.keys(result).length === 2, HOST_UNCONFIRMED)
    const run = verifiedRun(result.run, args.account, args.hostId, HOST_UNCONFIRMED)
    const expected = new Set([...(before?.keys ?? []), ...entries.map(([k]) => k)])
    ensure((!before || (before.createdAt === run.createdAt && run.updatedAt >= before.updatedAt)) &&
      run.keys.length === expected.size && run.keys.every(k => expected.has(k)), HOST_UNCONFIRMED)
  } catch (error) {
    sanitize(error, sending ? HOST_UNCONFIRMED : HOST_CHECK)
  }
}

export function startHosting(input: Runtime & Save): Promise<void> {
  return writeAppRun(input, false)
}

/** RunApp merges only the supplied fields. Its upsert has no run-id/version precondition: a stop
 * after our live read can recreate the run. Check continuity afterwards; never retry the write. */
export function updateAppHosting(input: Runtime & Save): Promise<void> {
  return writeAppRun(input, true)
}

export async function stopHosting(input: Runtime & {isCurrent: () => boolean}): Promise<void> {
  try {
    const args = {...input}
    ensure(typeof args.isCurrent === 'function', STALE)
    const check = await checkHosting(args)
    ensure(check.allowed && check.running, NOT_RUNNING)
    const result = await hostingAction(args, {_: 'StopApp', appId: args.hostId}, HOST_UNCONFIRMED)
    ensure(isMap(result) && Object.keys(result).length === 2 && result._ === 'AppRunResponse' && result.run === null, HOST_UNCONFIRMED)
  } catch (error) {
    sanitize(error, HOST_UNCONFIRMED)
  }
}

function changeCID(value: unknown): CID {
  ensure(typeof value === 'string' && value.length <= 128, PUBLIC_READ)
  let cid: CID
  try {
    cid = CID.parse(value)
  } catch {
    throw new SettingsError(PUBLIC_READ)
  }
  ensure(cid.version === 1 && cid.code === 0x71 && cid.toString() === value, PUBLIC_READ)
  return cid
}
function versionHeads(version: unknown): string[] {
  ensure(typeof version === 'string' && version.length <= 4096, PUBLIC_READ)
  const heads = version
    .split('.')
    .map((value) => changeCID(value).toString())
    .sort()
  ensure(heads.length === new Set(heads).size, PUBLIC_READ)
  return heads
}
function generation(value: unknown) {
  const raw = isMap(value) ? value.generation : undefined
  ensure(
    typeof raw === 'bigint' || typeof raw === 'number' || (typeof raw === 'string' && /^\d{1,16}$/.test(raw)),
    PUBLIC_READ,
  )
  const n = Number(raw)
  ensure(Number.isSafeInteger(n) && n >= 0, PUBLIC_READ)
  return n
}
function visibility(value: unknown): 'PUBLIC' | 'PRIVATE' {
  switch (value) {
    case 'PUBLIC':
    case 'RESOURCE_VISIBILITY_PUBLIC':
    case 1:
      return 'PUBLIC'
    case 'PRIVATE':
    case 'RESOURCE_VISIBILITY_PRIVATE':
    case 2:
      return 'PRIVATE'
    default:
      throw new SettingsError(PUBLIC_READ)
  }
}

function docState(document: unknown, account: string, path: string) {
  ensure(isMap(document) && document.account === account && document.path === path && isMap(document.metadata), STALE)
  const type = document.metadata.type
  ensure(type === HM + 'app' || type === HM + 'agent', STALE)
  const genesis = changeCID(document.genesis).toString()
  if (isMap(document.generationInfo) && document.generationInfo.genesis !== undefined)
    ensure(document.generationInfo.genesis === genesis, STALE)
  return {
    genesis,
    version: versionHeads(document.version).join('.'),
    generation: generation(document.generationInfo),
    type,
  }
}

async function publicRead(server: string, endpoint: string, params: Record<string, unknown>, limit: number) {
  const response = await request(apiUrl(server, endpoint, params), 'application/json', limit)
  const body = await responseBytes(response, limit, PUBLIC_READ)
  return decodeEnvelope(JSON.parse(new TextDecoder().decode(body))) as unknown
}

function checkResourceId(id: unknown, hostId: string, account: string, path: string, error: string) {
  ensure(isMap(id) && id.id === hostId && id.uid === account && !id.version && !id.blockRef && !id.blockRange &&
    JSON.stringify(id.path ?? []) === JSON.stringify(path ? path.slice(1).split('/') : []) &&
    (!id.pageParams || (isMap(id.pageParams) && !Object.keys(id.pageParams).length)), error)
}

async function latestDocument(server: string, hostId: string, account: string, path: string) {
  const resource = await publicRead(server, 'Resource', {id: hostId}, 512 * 1024)
  ensure(
    isMap(resource) && resource.type === 'document' && isMap(resource.document) && isMap(resource.document.metadata),
    STALE,
  )
  if (resource.id !== undefined) checkResourceId(resource.id, hostId, account, path, STALE)
  const state = docState(resource.document, account, path)
  return {
    ...state,
    visibility: visibility(resource.document.visibility),
    config: resource.document.metadata.publicConfig,
    destination: resource.document.metadata.appEnvironmentUrl,
  }
}

const MAX_HISTORY = 4096
function nextDepth(history: unknown, genesis: string, version: string) {
  ensure(isMap(history) && versionHeads(history.latestVersion).join('.') === version, STALE)
  ensure(
    Array.isArray(history.changes) && history.changes.length > 0 && history.changes.length <= MAX_HISTORY,
    PUBLIC_READ,
  )
  const counts = new Map<string, number>(),
    children = new Map<string, string[]>()
  let links = 0
  for (const change of history.changes) {
    ensure(isMap(change) && Array.isArray(change.deps) && (links += change.deps.length) <= MAX_HISTORY * 4, PUBLIC_READ)
    const id = changeCID(change.id).toString()
    ensure(
      !counts.has(id) &&
        (id === genesis ? change.deps.length === 0 : change.deps.length > 0) &&
        new Set(change.deps).size === change.deps.length,
      PUBLIC_READ,
    )
    counts.set(id, change.deps.length)
    for (const dep of change.deps) {
      const list = children.get(changeCID(dep).toString()) ?? []
      list.push(id)
      children.set(dep, list)
    }
  }
  const queue = [genesis],
    depths = new Map([[genesis, 0]])
  ensure(counts.has(genesis), PUBLIC_READ)
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]!
    for (const child of children.get(id) ?? []) {
      depths.set(child, Math.max(depths.get(child) ?? 0, depths.get(id)! + 1))
      const left = counts.get(child)! - 1
      counts.set(child, left)
      if (left === 0) queue.push(child)
    }
  }
  ensure(queue.length === counts.size, PUBLIC_READ)
  const heads = version.split('.')
  ensure(
    heads.every((head) => depths.has(head) && !children.has(head)),
    PUBLIC_READ,
  )
  return 1 + Math.max(...heads.map((head) => depths.get(head)!))
}

type Publication = Authority & {server: string; document: unknown; isCurrent: () => boolean}

export function publishPublic(input: Publication & Save): Promise<void> {
  return publishAttributes(input, {kind: 'public', patch: input.patch})
}

export function publishHostingServer(input: Publication & {destination: string}): Promise<void> {
  return publishAttributes(input, {kind: 'hosting', destination: input.destination})
}

/** Publish an owner-signed Change and Ref on the verified generation and heads. No bulk metadata replacement. */
async function publishAttributes(input: Publication, edit: {kind: 'public'; patch: Save['patch']} | {kind: 'hosting'; destination: string}): Promise<void> {
  let sent = false
  try {
    const args = {...input}
    ensure(typeof args.isCurrent === 'function', STALE)
    const path = ownerPath(args.account, args.hostId)
    const server = safeBase(args.server)
    const doc = docState(args.document, args.account, path)
    ensure(edit.kind !== 'hosting' || doc.type === HM + 'app', STALE)
    const entries: [string, ConfigScalar][] = edit.kind === 'hosting'
      ? [['appEnvironmentUrl', hostingBase(edit.destination)]]
      : snapshotPatch(edit.patch, false)
    authorize(args, args.isCurrent)
    const history = await publicRead(server, 'ListChanges', {targetId: args.hostId}, 1024 * 1024)
    const depth = nextDepth(history, doc.genesis, doc.version)
    const latest = await latestDocument(server, args.hostId, args.account, path)
    ensure(
      latest.version === doc.version &&
        latest.genesis === doc.genesis &&
        latest.generation === doc.generation &&
        latest.type === doc.type &&
        (latest.config === undefined || isMap(latest.config)),
      STALE,
    )
    if (isMap(args.document) && args.document.visibility !== undefined)
      ensure(visibility(args.document.visibility) === latest.visibility, STALE)
    ensure(latest.visibility !== 'PRIVATE' || /^\/[^/]+$/.test(path), PUBLIC_READ)
    const key = authorize(args, args.isCurrent)
    const signer = {principal: principalFromEd25519(key.publicKey), sign: async (bytes: Uint8Array) => key.sign(bytes)}
    const timestampMs = wireTimestamp(args.now)
    ensure(Number.isSafeInteger(timestampMs), PUBLIC_READ)
    const unsigned = createChangeOps({
      timestampMs,
      genesisCid: changeCID(doc.genesis),
      deps: doc.version.split('.').map(changeCID),
      depth,
      ops: entries.map(([name, value]) => ({
        type: 'SetAttributes', attrs: [{key: edit.kind === 'hosting' ? [name] : ['publicConfig', name], value}],
      })),
    })
    const change = await createChange(unsigned.unsignedBytes, signer)
    const version = change.cid.toString()
    const ref = await createVersionRef(
      {
        space: args.account,
        path,
        genesis: doc.genesis,
        version,
        generation: doc.generation,
        visibility: latest.visibility === 'PRIVATE' ? 'Private' : undefined,
        timestampMs,
      },
      signer,
    )
    const body = strictEncode({blobs: [{cid: version, data: change.bytes}, ...ref.blobs]})
    ensure(body.length <= MAX_PATCH_BYTES, INVALID_PATCH)
    authorize(args, args.isCurrent)
    sent = true
    const response = await request(`${server}/api/PublishBlobs`, 'application/json', 16 * 1024, body)
    ensure(response.ok && !response.redirected, PUBLIC_REFUSED)
    const confirmed = await latestDocument(server, args.hostId, args.account, path)
    const config = confirmed.config
    ensure(
      confirmed.version.split('.').includes(version) &&
        confirmed.genesis === doc.genesis &&
        confirmed.generation === doc.generation &&
        confirmed.visibility === latest.visibility &&
        confirmed.type === doc.type &&
        (config === undefined || isMap(config)) &&
        entries.every(([name, value]) => {
          if (edit.kind === 'hosting') return confirmed.destination === value
          const actual = isMap(config) && own(config, name) ? config[name] : undefined
          return value === null ? actual == null : actual === value
        }),
      PUBLIC_UNCONFIRMED,
    )
  } catch (error) {
    if (sent && error instanceof SettingsError && error.message !== PUBLIC_REFUSED)
      throw new SettingsError(PUBLIC_UNCONFIRMED)
    sanitize(error, sent ? PUBLIC_UNCONFIRMED : PUBLIC_READ)
  }
}
