import {CID} from 'multiformats/cid'
import {encode} from '../crypto/cbor'
import {signDocumentAttributes, type AttributeEdit, type AttributePublishBase} from '../crypto/document-attributes'
import {principalFromEd25519, yieldCryptoTurn} from '../crypto/primitives'
import {signerFor, type SecretStore} from '../identity'
import {api} from './client'
import {previousProfile} from '../profile/load'

export type {AttributeEdit}
type Metadata = Record<string, unknown>
type Schema = Record<string, any>
type Target = {server: string; account: string; path: string; version: string; signerUid: string}
type SchemaInfo = {schema: Schema | null; schemaRef: string; schemaSource: 'none' | 'own' | 'inherited'}
/** Keep this object in the data module, not serialized Contract state. version is the selector ('' for live). */
export type DocumentAttributesSession = Readonly<
  Target &
    SchemaInfo & {
      metadata: Metadata
      documentVersion: string
      canWrite: boolean
      readOnlyReason: string
    }
>
export type DocumentAttributesResult = {
  version: string
  signedVersion: string
  versionNumber: number
  concurrent: boolean
  valuesKept: boolean
  metadata: Metadata
}
type DocumentState = {
  version: string
  genesis: string
  generation: number
  visibility: 'PUBLIC' | 'PRIVATE' | null
  metadata: Metadata
}
type Pending = {cid: string; body: Uint8Array; base: string; intent: string; capability?: string}
type Owner = {opened: DocumentState; busy: boolean; pending?: Pending; done?: DocumentAttributesResult}
const owners = new WeakMap<DocumentAttributesSession, Owner>()
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k)
const record = (o: unknown): o is Record<string, any> => o !== null && typeof o === 'object' && !Array.isArray(o)
const sortedHeads = (version: string) => version.split('.').sort().join('.')
const sameHeads = (a: string, b: string) => sortedHeads(a) === sortedHeads(b)

function documentId(account: string, path: string, version = '') {
  if (
    !/^[A-Za-z0-9]+$/.test(account) ||
    (path &&
      (!path.startsWith('/') ||
        path
          .slice(1)
          .split('/')
          .some((s) => !s || s === '.' || s === '..' || s.startsWith(':'))))
  )
    throw new Error('Open the exact Seed document before editing its attributes.')
  return (
    'hm://' +
    account +
    path.split('/').map(encodeURIComponent).join('/') +
    (version ? '?v=' + encodeURIComponent(version) : '')
  )
}
function visibilityOf(v: unknown): DocumentState['visibility'] {
  if (v === 'PRIVATE' || v === 2 || v === 'RESOURCE_VISIBILITY_PRIVATE') return 'PRIVATE'
  if (v === 'PUBLIC' || v === 1 || v === 'RESOURCE_VISIBILITY_PUBLIC') return 'PUBLIC'
  return null // Never turn unknown or absent visibility into a public Ref.
}
async function readDocument(t: Target, version = ''): Promise<DocumentState> {
  const r = await api(t.server, 'Resource', {id: documentId(t.account, t.path, version)})
  const d = r?.document
  if (
    r?.type !== 'document' ||
    d?.account !== t.account ||
    d.path !== t.path ||
    typeof d.version !== 'string' ||
    !d.version ||
    (version && !sameHeads(d.version, version))
  )
    throw new Error('The exact document or requested version is no longer available.')
  if (!record(d.metadata) || !d.genesis) throw new Error('The server returned an incomplete document.')
  const raw = d.generationInfo?.generation
  const generation = raw == null || raw === '' ? NaN : Number(raw)
  if (
    !Number.isSafeInteger(generation) ||
    generation < 0 ||
    (d.generationInfo?.genesis && d.generationInfo.genesis !== d.genesis)
  )
    throw new Error('The document generation could not be verified.')
  return {
    version: d.version,
    generation,
    genesis: d.genesis,
    visibility: visibilityOf(d.visibility),
    metadata: d.metadata,
  }
}

/** ListCapabilities includes ancestor grants; the protobuf spells an exact-only grant isExact. */
async function permission(t: Target): Promise<string | null> {
  if (!t.signerUid) return null
  if (t.signerUid === t.account) return '' // owner needs no capability CID
  const r = await api(t.server, 'ListCapabilities', {targetId: documentId(t.account, t.path)})
  if (!Array.isArray(r?.capabilities)) throw new Error('Write access could not be verified.')
  const cap = r.capabilities.find(
    (c: any) =>
      c?.account === t.account &&
      c.delegate === t.signerUid &&
      (c.role === 'WRITER' || c.role === 'AGENT') &&
      typeof c.id === 'string' &&
      c.id &&
      typeof c.path === 'string' &&
      (t.path === c.path || (!c.isExact && !c.noRecursive && t.path.startsWith(c.path + '/'))),
  )
  return cap?.id ?? null
}

/** Seed binds a document to its own attributesSchema, else its direct parent's childAttributesSchema. */
async function effectiveSchema(t: Target, metadata: Metadata): Promise<SchemaInfo> {
  let ref = metadata.attributesSchema,
    source: SchemaInfo['schemaSource'] = 'own'
  if (!ref && t.path) {
    const parentPath = t.path.slice(0, t.path.lastIndexOf('/'))
    const parent = await api(t.server, 'Resource', {id: documentId(t.account, parentPath)})
    if (parent?.type === 'document' && parent.document?.account === t.account && parent.document.path === parentPath) {
      ref = parent.document.metadata?.childAttributesSchema
    } else if (parent?.type !== 'not-found' && parent?.type !== 'tombstone')
      throw new Error('The parent’s schema could not be checked.')
    source = 'inherited'
  }
  if (!ref) return {schema: null, schemaRef: '', schemaSource: 'none'}
  const error = 'The attributes schema could not be loaded.'
  if (typeof ref !== 'string') throw new Error(error)
  let blob = ref
  if (ref.startsWith('hm://')) {
    const r = await api(t.server, 'Resource', {id: ref})
    if (r?.type !== 'document') throw new Error(error)
    blob = r.document?.metadata?.schemaDefinition
  }
  if (typeof blob !== 'string' || !blob.startsWith('ipfs://')) throw new Error(error)
  const cid = blob.slice(7)
  if (CID.parse(cid).code !== 0x71) throw new Error(error)
  const result = await api(t.server, 'GetCID', {cid})
  if (!record(result?.value)) throw new Error(error)
  return {schema: result.value, schemaRef: ref, schemaSource: source}
}

export async function loadDocumentAttributes(
  server: string,
  account: string,
  path: string | string[],
  version: string | null | undefined,
  signerUid: string | null,
): Promise<DocumentAttributesSession> {
  if (Array.isArray(path) && path.some((s) => !s || s.includes('/'))) throw new Error('Invalid document path.')
  const target: Target = {
    server,
    account,
    path: Array.isArray(path) ? (path.length ? '/' + path.join('/') : '') : path,
    version: version ?? '',
    signerUid: signerUid ?? '',
  }
  const opened = await readDocument(target, target.version)
  const [schema, grant] = await Promise.all([
    effectiveSchema(target, opened.metadata),
    target.version ? null : permission(target),
  ])
  const readOnlyReason = target.version
    ? 'This is a pinned version. Go to latest to edit.'
    : !opened.visibility
      ? 'Document visibility could not be verified.'
      : grant === null
        ? 'This identity does not have write access.'
        : ''
  const session = Object.freeze({
    ...target,
    ...schema,
    documentVersion: opened.version,
    metadata: opened.metadata,
    canWrite: !readOnlyReason,
    readOnlyReason,
  })
  owners.set(session, {opened, busy: false})
  return session
}

type Snapshot = {document: DocumentState; base: AttributePublishBase; ids: Set<string>; headTime: number}
async function snapshot(t: Target, opened: DocumentState): Promise<Snapshot> {
  // Resource is exact; ListChanges names the *latest* version, even if passed a pinned id.
  for (let i = 0; i < 2; i++) {
    const d = await readDocument(t)
    if (
      d.genesis !== opened.genesis ||
      d.generation !== opened.generation ||
      d.visibility !== opened.visibility ||
      !d.visibility
    )
      throw new Error('Document identity or visibility changed. Reopen Attributes.')
    const h = await api(t.server, 'ListChanges', {targetId: documentId(t.account, t.path)})
    if (typeof h?.latestVersion !== 'string' || !sameHeads(h.latestVersion, d.version)) continue
    try {
      const base = previousProfile({...d, generationInfo: {generation: d.generation}}, {...h, latestVersion: d.version})
      const ids = new Set<string>(),
        deps = new Set<string>(),
        heads = new Set(d.version.split('.'))
      let headTime = 0
      for (const c of h.changes) {
        if (ids.has(c.id)) throw new Error()
        ids.add(c.id)
        for (const parent of c.deps) deps.add(parent)
        if (heads.has(c.id) && c.createTime) {
          const ts = Date.parse(c.createTime)
          if (!Number.isFinite(ts)) throw new Error()
          headTime = Math.max(headTime, ts)
        }
      }
      // A CID somewhere in an unrelated branch is not confirmation. All tips of this
      // complete, connected DAG must be exactly the heads reported by the exact Resource.
      for (const id of ids) if (heads.has(id) === deps.has(id)) throw new Error()
      return {document: d, base, ids, headTime}
    } catch {
      throw new Error('The server returned incomplete document history.')
    }
  }
  throw new Error('The document changed while its history was loading. Retry.')
}

function copyEdits(input: AttributeEdit[]): AttributeEdit[] {
  const edits = input.map(({key, value}) => {
    if (
      !Array.isArray(key) ||
      !key.length ||
      key.some((k) => typeof k !== 'string' || !k.trim() || ['__proto__', 'constructor', 'prototype'].includes(k))
    )
      throw new Error('Enter a valid attribute name.')
    if (value !== null && typeof value !== 'string' && typeof value !== 'boolean' && !Number.isSafeInteger(value))
      throw new Error('Enter text, a whole number or a boolean.')
    return {key: [...key], value}
  })
  if (!edits.length) throw new Error('There are no attribute changes to save.')
  const keys = new Set(edits.map((e) => JSON.stringify(e.key)))
  if (
    keys.size !== edits.length ||
    edits.some((e) => e.key.some((_, i) => keys.has(JSON.stringify(e.key.slice(0, i)))))
  )
    throw new Error('An attribute change overlaps another change.')
  return edits
}

/** Copy only the traversed groups; nothing from this preview object is published. */
function applyEdits(metadata: Metadata, edits: AttributeEdit[]) {
  const result = {...metadata}
  for (const {key, value} of edits) {
    let row = result
    for (const k of key.slice(0, -1)) {
      const sub = own(row, k) ? row[k] : undefined
      if (sub !== undefined && !record(sub)) throw new Error(`${k} is no longer an attribute group. Reopen Attributes.`)
      row = row[k] = {...(sub as Metadata | undefined)}
    }
    const k = key[key.length - 1]!
    if (value === null) delete row[k]
    else {
      if (record(row[k]) || Array.isArray(row[k]))
        throw new Error(`Remove the ${k} group explicitly instead of overwriting it.`)
      row[k] = value
    }
  }
  return result
}

function calendarDate(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return false
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}
// Mobile checks direct struct fields, required fields, primitive constraints and literal unions.
// This is not the complete Seed schema engine (external type extensions, patterns, etc.).
function validateNode(schema: unknown, value: unknown, label: string) {
  if (!record(schema)) {
    if (schema !== value) throw new Error(`${label} does not match its declared value.`)
    return
  }
  if (own(schema, 'value')) validateNode(schema.value, value, label)
  if (Array.isArray(schema.anyOf) && schema.anyOf.every((v: unknown) => !record(v))) {
    if (!schema.anyOf.includes(value)) throw new Error(`Choose a declared value for ${label}.`)
  }
  const type = typeof schema.type === 'string' ? schema.type.replace(/^hm:\/\/hyper\.media\/(?:schema\/)?/, '') : ''
  const format = schema.format ?? type
  const invalid = () => {
    throw new Error(`Enter a valid ${format || 'value'} for ${label}.`)
  }
  if (
    (type === 'string' && typeof value !== 'string') ||
    (type === 'integer' && !Number.isSafeInteger(value)) ||
    (type === 'boolean' && typeof value !== 'boolean')
  )
    invalid()
  if (typeof value === 'number' && (value < schema.minimum || value > schema.maximum)) invalid()
  if (
    typeof value === 'string' &&
    (Array.from(value).length < schema.minLength || Array.from(value).length > schema.maxLength)
  )
    invalid()
  if (format === 'date' && !calendarDate(value)) invalid()
  if (
    format === 'date-time' &&
    (typeof value !== 'string' ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.test(value) ||
      !Number.isFinite(Date.parse(value)) ||
      !calendarDate(value.slice(0, 10)))
  )
    invalid()
  if (format === 'ipfs-url') {
    try {
      if (typeof value !== 'string' || !value.startsWith('ipfs://')) invalid()
      CID.parse((value as string).slice(7))
    } catch {
      invalid()
    }
  }
  if (format === 'hm-url' && (typeof value !== 'string' || !/^hm:\/\/[^\s/?#]+(?:[/?#][^\s]*)?$/.test(value))) invalid()
  if (type === 'struct' || record(schema.properties)) {
    if (!record(value)) return invalid()
    for (const [key, p] of Object.entries(schema.properties ?? {})) {
      if (!record(p)) continue
      const name = label ? `${label}.${key}` : key
      if (!own(value, key) || value[key] === null || value[key] === undefined || (p.required && value[key] === '')) {
        if (p.required) throw new Error(`${name} is required.`)
      } else if (own(p, 'value')) validateNode(p.value, value[key], name)
    }
  }
}
async function validateRebase(t: Target, d: DocumentState, edits: AttributeEdit[]) {
  const next = applyEdits(d.metadata, edits)
  const {schema} = await effectiveSchema(t, next)
  if (schema) validateNode(schema, next, '')
  return next
}

/** While true, offer Retry for the same edits rather than starting another signed attempt. */
export function hasPendingDocumentAttributes(session: DocumentAttributesSession): boolean {
  return !!owners.get(session)?.pending
}

function checkCurrent(isCurrent: () => boolean) {
  if (isCurrent() !== true) throw new Error('The active document or selected identity changed. Reopen Attributes.')
}
function requireSigner(store: SecretStore, session: DocumentAttributesSession) {
  const key = signerFor(store, session.signerUid)
  if (!key) throw new Error('The selected signing identity is no longer on this device.')
  return key
}
function confirmed(
  owner: Owner,
  snap: Snapshot,
  p: Pending,
  edits: AttributeEdit[],
): DocumentAttributesResult | undefined {
  if (!snap.ids.has(p.cid)) return
  const result = {
    version: snap.document.version,
    signedVersion: p.cid,
    versionNumber: snap.ids.size,
    valuesKept: edits.every((e) => originalValue(snap.document.metadata, e.key) === e.value),
    concurrent: !sameHeads(owner.opened.version, p.base) || snap.document.version !== p.cid,
    metadata: snap.document.metadata,
  }
  owner.done = result
  owner.pending = undefined
  return result
}
function originalValue(meta: Metadata, key: string[]) {
  let v: unknown = meta
  for (const k of key) v = record(v) && own(v, k) ? v[k] : undefined
  return v ?? null
}

/**
 * One live sheet owns one session. Pass a synchronous guard over the sheet/target/selected
 * identity, and the current Contract epoch time in ms. Never create a new session for Retry.
 * HTTP publication is not compare-and-swap: we re-read before sending, then confirm membership
 * in the current version's DAG rather than assuming a 2xx or matching field values is an ack.
 */
export async function saveDocumentAttributes(
  store: SecretStore,
  session: DocumentAttributesSession,
  input: AttributeEdit[],
  isCurrent: () => boolean,
  nowMs?: number,
  assets: {cid: string; data: Uint8Array}[] = [],
): Promise<DocumentAttributesResult> {
  const owner = owners.get(session)
  if (!owner || session.version || !session.canWrite)
    throw new Error(session.readOnlyReason || 'Reopen Attributes before saving.')
  checkCurrent(isCurrent)
  if (owner.busy) throw new Error('Already saving attributes.')
  if (owner.done) throw new Error('These attributes have already been saved.')
  owner.busy = true
  try {
    const edits = copyEdits(input).filter(({key, value}) => originalValue(owner.opened.metadata, key) !== value)
    if (!edits.length) throw new Error('There are no attribute changes to save.')
    const intent = JSON.stringify(edits.map((e) => JSON.stringify([e.key, e.value])).sort())
    if (owner.pending && owner.pending.intent !== intent)
      throw new Error('Retry the original changes to confirm the pending save first.')
    for (let guard = 0; guard < 2; guard++) {
      const snap = await snapshot(session, owner.opened)
      checkCurrent(isCurrent)
      let pending = owner.pending
      if (pending) {
        const ack = confirmed(owner, snap, pending, edits)
        if (ack) return ack
        if (!sameHeads(snap.base.version, pending.base))
          throw new Error('A save is unconfirmed and the document advanced. Check again; it is not safe to resend.')
      }
      if (owner.opened.version.split('.').some((id) => !snap.ids.has(id)))
        throw new Error('The original version is no longer in the document history.')
      const [cap] = await Promise.all([permission(session), validateRebase(session, snap.document, edits)])
      checkCurrent(isCurrent)
      if (cap === null) throw new Error('The selected identity no longer has write access.')
      await yieldCryptoTurn()
      checkCurrent(isCurrent)
      const key = requireSigner(store, session)
      if (!pending) {
        // The host supplies its clock. A deterministic logical tick is also possible for
        // callers without a clock, but only if the server reported the dependencies' time.
        if (nowMs !== undefined && (!Number.isFinite(nowMs) || nowMs < 0)) throw new Error('Invalid signing time.')
        const timestampMs = Math.max(Math.round(nowMs ?? 0), snap.headTime + 1)
        if (nowMs === undefined && !snap.headTime) throw new Error('Pass the current time before signing.')
        const signed = await signDocumentAttributes(
          {
            account: session.account,
            path: session.path,
            base: snap.base,
            edits,
            timestampMs,
            capability: cap || undefined,
            visibility: snap.document.visibility === 'PRIVATE' ? 'Private' : undefined,
          },
          {principal: principalFromEd25519(key.publicKey), sign: async (bytes) => key.sign(bytes)},
        )
        pending = {
          cid: signed.version,
          body: encode({blobs: [...assets, ...signed.blobs]}),
          base: snap.base.version,
          intent,
          capability: cap || undefined,
        }
      }
      // Revalidate the schema (the type document or parent can move independently), the
      // capability and the exact current head. No unbounded signing loop if it keeps moving.
      await validateRebase(session, snap.document, edits)
      const [head, grant] = await Promise.all([readDocument(session), permission(session)])
      checkCurrent(isCurrent)
      requireSigner(store, session)
      if (grant === null || (grant || undefined) !== pending.capability)
        throw new Error('Write permission changed. Retry after checking access.')
      if (
        head.genesis !== snap.base.genesis ||
        head.generation !== snap.base.generation ||
        head.visibility !== snap.document.visibility
      )
        throw new Error('Document identity or visibility changed before publication.')
      if (!sameHeads(head.version, pending.base)) continue // Discard only never-sent bytes.
      owner.pending = pending // Before fetch: a timeout can occur after the server stored both blobs.
      let reply: Response
      try {
        reply = await fetch(session.server.replace(/\/+$/, '') + '/api/PublishBlobs', {
          method: 'POST',
          exactTimeout: 15000,
          headers: {'Content-Type': 'application/cbor', Accept: 'application/json'},
          body: pending.body,
        } as any)
      } catch {
        throw new Error('The save was sent but not confirmed. Retry to check the signed change.')
      }
      if (!reply.ok) throw new Error(`The server answered ${reply.status}. Retry to check the signed change.`)
      const latest = await snapshot(session, owner.opened)
      checkCurrent(isCurrent)
      const ack = confirmed(owner, latest, pending, edits)
      if (ack) return ack
      throw new Error('The server has not confirmed the signed change yet. Retry to check.')
    }
    throw new Error('The document keeps changing. Retry to check the latest version.')
  } finally {
    owner.busy = false
  }
}
