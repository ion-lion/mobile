import {base64} from '@scure/base'
import {encode as encodeSchema} from '../crypto/cbor'
import {CID} from 'multiformats/cid'
import {cidFromBytes} from '../crypto/blob'
import type {SecretStore} from '../identity/index'
import {api} from './client'
import {hmUrl, parseRef} from './ids'
import {checkToolDraftBase, type ToolDefinitionEdits} from './tool-drafts'
import {checkToolPublication, checkToolWriteAccess, publishToolDefinition, type ToolPublishReceipt} from './tool-publish'

const schemas = ['inputSchema', 'outputSchema', 'publicConfigSchema', 'privateConfigSchema'] as const
const fields = ['name', 'description', 'source', ...schemas] as const
type Field = (typeof fields)[number]
type Definition = Record<Field, string>
type Schema = Record<string, unknown>
export type ToolEditArgs = readonly [owner: string, server: string, ref: string, version: string, live: boolean, account: string, operation: string, field: string, value: string, now: number]
export type ToolEditReply = Definition & {owner: string; editable: boolean; dirty: boolean; error: string; conflict: boolean; uncertain: boolean; signer: string; revision: string; published: boolean}
export type ToolEditStorage = {fs: {readFile(path: string): Promise<ArrayBuffer | Uint8Array>; atomicWriteFile(path: string, bytes: Uint8Array): Promise<unknown>}}
type Frozen<T> = T extends object ? {readonly [P in keyof T]: Frozen<T[P]>} : T
export type ToolDraftSnapshot = Readonly<{revision: string; baseVersion: string; source: string; inputSchema: Frozen<Schema> | null; outputSchema: Frozen<Schema> | null; publicConfigSchema: Frozen<Schema> | null; privateConfigSchema: Frozen<Schema> | null}>

type Target = {server: string; toolId: string; signerUid: string; uid: string; path: string}
type Draft = {server: string; toolId: string; signerUid: string; baseVersion: string; genesis: string; edits: Partial<Definition>; receipt?: ToolPublishReceipt}
type Published = {genesis: string; version: string; metadata: Record<string, unknown>}
const file = 'app:/data/tool-definition-drafts-v1.json'
const conflictError = 'A newer version was published. Your draft is still here.'
const uncertainError = 'Publication has not been confirmed. Check again before trying to publish.'
const saveError = 'Couldn’t save the draft. Retry before leaving to keep your edits.'
const maxSource = 256 * 1024
const maxSchema = 128 * 1024
const blank = (): Definition => ({name: '', description: '', source: '', inputSchema: '', outputSchema: '', publicConfigSchema: '', privateConfigSchema: ''})
const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const sameVersion = (baseVersion: string, tip: string) => checkToolDraftBase({baseVersion}, tip) === 'current'
const scope = ({server, toolId, signerUid}: Pick<Draft, 'server' | 'toolId' | 'signerUid'>) => JSON.stringify([server, toolId, signerUid])
const text = (value: unknown) => typeof value === 'string' ? value : ''
const bytes = (value: string) => new TextEncoder().encode(value)
const decode = (value: Uint8Array | ArrayBuffer) => new TextDecoder('utf-8', {fatal: true}).decode(value)
const message = (error: unknown) => error instanceof Error ? error.message : 'Could not open the tool definition.'

function target(server: string, ref: string, account: string): Target {
  const url = new URL(server)
  if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))))
    throw new Error('Use a secure tool gateway.')
  const {uid, path} = parseRef(ref)
  if (!uid || ref.includes('://') || /[?#]/.test(ref)) throw new Error('Open the live tool to edit its definition.')
  return {server: url.href.replace(/\/+$/, ''), toolId: hmUrl(ref), signerUid: account, uid, path: path.length ? '/' + path.join('/') : ''}
}

async function publication(at: Target, version?: string): Promise<Published> {
  const res = await api(at.server, 'Resource', {id: at.toolId + (version ? `?v=${encodeURIComponent(version)}` : '')})
  const doc = res?.document
  if (res?.type !== 'document' || doc?.account !== at.uid || doc.path !== at.path ||
      !record(doc.metadata) || doc.metadata.type !== 'hm://hyper.media/tool' || !text(doc.version) || !text(doc.genesis) ||
      (version && !sameVersion(version, doc.version)) ||
      (doc.visibility !== undefined && !['PUBLIC', 'RESOURCE_VISIBILITY_PUBLIC', 1].includes(doc.visibility)))
    throw new Error('The published tool definition could not be verified. Reopen its page.')
  return doc
}

function ipfs(ref: unknown): CID | undefined {
  if (typeof ref !== 'string') return
  const match = /^(?:ipfs:\/\/)?([a-zA-Z0-9]+)$/.exec(ref)
  if (!match) return
  try { return CID.parse(match[1]!) } catch { return }
}

async function readSchema(server: string, ref: unknown): Promise<string> {
  if (ref === undefined || ref === null || ref === '') return ''
  if (typeof ref !== 'string') throw new Error('A published schema reference is invalid.')
  const cid = ipfs(ref)
  if (cid?.code === 0x71) {
    const result = await api(server, 'GetCID', {cid: cid.toString()})
    if (record(result?.value)) return JSON.stringify(result.value, null, 2)
  } else if (ref.startsWith('hm://hyper.media/')) {
    // Preserve built-in links as links unless the writer explicitly replaces the schema.
    const primitive = ref.slice('hm://hyper.media/'.length)
    if (['any', 'none', 'struct', 'string', 'integer', 'float', 'boolean', 'null', 'map', 'list', 'page-input', 'url', 'hm-url', 'ipfs-url', 'date', 'date-time'].includes(primitive)) {
      const node = primitive === 'any' ? {} : primitive === 'none' ? {anyOf: []} : primitive === 'page-input' ? {type: 'hm://hyper.media/struct', properties: {}} : {type: ref}
      return JSON.stringify(node, null, 2)
    }
  } else if (/^hm:\/\/[^?#]+$/.test(ref)) {
    const result = await api(server, 'Resource', {id: ref})
    const definition = result?.type === 'document' ? ipfs(result.document?.metadata?.schemaDefinition) : undefined
    if (definition?.code === 0x71) return readSchema(server, `ipfs://${definition}`)
  }
  throw new Error('A published schema could not be read.')
}

async function readCode(server: string, ref: unknown): Promise<string> {
  if (ref === undefined || ref === null || ref === '') return ''
  const cid = ipfs(ref)
  if (cid?.code !== 0x70) throw new Error('The published index.ts reference is unreadable.')
  const reply = await fetch(`${server}/ipfs/${cid}/index.ts`, {credentials: 'omit', redirect: 'error', exactTimeout: 15000} as RequestInit)
  if (!reply.ok || reply.redirected) throw new Error('Could not load the published index.ts.')
  return decode(await reply.arrayBuffer())
}

// The signed version names immutable references. Cache only public text, never private overlays.
const defaults = new Map<string, Promise<Definition>>()
function definition(at: Target, doc: Published): Promise<Definition> {
  const key = JSON.stringify([at.server, at.toolId, doc.genesis, doc.version])
  const cached = defaults.get(key)
  if (cached) return cached
  const next = (async () => {
    const [source, inputSchema, outputSchema, publicConfigSchema, privateConfigSchema] = await Promise.all([
      readCode(at.server, doc.metadata.code), ...schemas.map(field => readSchema(at.server, doc.metadata[field])),
    ])
    return {name: text(doc.metadata.name), description: text(doc.metadata.summary), source, inputSchema: inputSchema!, outputSchema: outputSchema!, publicConfigSchema: publicConfigSchema!, privateConfigSchema: privateConfigSchema!}
  })()
  if (defaults.size >= 16) defaults.delete(defaults.keys().next().value!)
  defaults.set(key, next)
  void next.catch(() => { if (defaults.get(key) === next) defaults.delete(key) })
  return next
}

async function rows(storage: ToolEditStorage): Promise<Draft[]> {
  let data: ArrayBuffer | Uint8Array
  try { data = await storage.fs.readFile(file) }
  catch (cause) { if ((cause as {code?: string})?.code === 'ENOENT') return []; throw cause }
  let list: unknown
  try { list = JSON.parse(decode(data)) } catch { throw new Error('Tool draft storage is unreadable.') }
  if (!Array.isArray(list)) throw new Error('Tool draft storage is unreadable.')
  const seen = new Set<string>()
  return list.map((row: unknown) => {
    if (!record(row) || !['server', 'toolId', 'signerUid', 'baseVersion', 'genesis'].every(key => text(row[key])) ||
        !record(row.edits) || !Object.entries(row.edits).every(([k, v]) => fields.includes(k as Field) && typeof v === 'string'))
      throw new Error('Tool draft storage is unreadable.')
    const draft = row as Draft
    if (seen.has(scope(draft))) throw new Error('Tool draft storage is unreadable.')
    seen.add(scope(draft))
    if (draft.receipt !== undefined && (!record(draft.receipt) || scope(draft.receipt) !== scope(draft) ||
        draft.receipt.genesis !== draft.genesis || !ipfs(draft.receipt.version))) throw new Error('Tool publication receipt is unreadable.')
    return draft
  })
}

// The filesystem belongs to one Exact JS runtime. Serialize entire operations, not just the write:
// a slow edit may not race past a later edit, discard, authorization check, or publication.
let tail: Promise<unknown> = Promise.resolve()
function ordered<T>(work: () => Promise<T>): Promise<T> {
  const result = tail.then(work)
  tail = result.catch(() => {})
  return result
}
const unsaved = new Map<string, Draft | null>()
async function persist(storage: ToolEditStorage, at: Target, row: Draft | null): Promise<void> {
  const key = scope(at)
  const rest = (await rows(storage)).filter(candidate => scope(candidate) !== key)
  if (row) rest.push(row)
  await storage.fs.atomicWriteFile(file, bytes(JSON.stringify(rest)))
  unsaved.delete(key)
}

function revision(at: Target, row: Draft, data: Definition): string {
  return cidFromBytes(bytes(JSON.stringify([scope(at), row.genesis, row.baseVersion, fields.map(field => data[field])]))).toString()
}

function ipld(value: unknown, depth = 0): unknown {
  if (depth > 64) throw new Error('Schema is too deeply nested.')
  if (typeof value === 'number' && (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))))
    throw new Error('Schema contains an unsupported number.')
  if (Array.isArray(value)) return value.map(item => ipld(item, depth + 1))
  if (!record(value)) return value
  if (Object.hasOwn(value, '/')) {
    const link = value['/']
    if (Object.keys(value).length === 1 && typeof link === 'string') return CID.parse(link)
    if (Object.keys(value).length === 1 && record(link) && Object.keys(link).length === 1 && typeof link.bytes === 'string') return base64.decode(link.bytes)
    throw new Error('Invalid DAG-JSON link or bytes.')
  }
  return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, ipld(v, depth + 1)]))
}

// Check known recursive schema positions, but preserve extension keys and named schema types.
function shape(node: unknown, depth = 0): void {
  if (depth > 64) throw new Error('Schema is too deeply nested.')
  if (node === null || ['string', 'number', 'boolean'].includes(typeof node)) return // literal arm
  if (!record(node)) throw new Error('Expected a schema node.')
  for (const key of ['type', 'description', 'name', 'format'] as const) {
    if (Object.hasOwn(node, key) && typeof node[key] !== 'string') throw new Error(`${key} must be text.`)
  }
  for (const key of ['properties', 'optionalProperties', 'defs', '$defs'] as const) {
    if (Object.hasOwn(node, key)) {
      if (!record(node[key])) throw new Error(`${key} must be an object.`)
      for (const child of Object.values(node[key])) shape(child, depth + 1)
    }
  }
  for (const key of ['anyOf', 'allOf', 'oneOf'] as const) {
    if (Object.hasOwn(node, key)) {
      if (!Array.isArray(node[key])) throw new Error(`${key} must be a list.`)
      for (const child of node[key]) shape(child, depth + 1)
    }
  }
  for (const key of ['items', 'values', 'keys'] as const) {
    if (Object.hasOwn(node, key)) shape(node[key], depth + 1)
  }
}

function schema(field: typeof schemas[number], raw: string): Schema | null {
  if (!raw.trim()) return null
  const label = {inputSchema: 'Input schema', outputSchema: 'Output schema', publicConfigSchema: 'Public config fields', privateConfigSchema: 'Private config fields'}[field]
  if (bytes(raw).length > maxSchema) throw new Error(`${label}: schema is too large.`)
  let node: unknown
  try { node = JSON.parse(raw) } catch { throw new Error(`${label}: enter a valid JSON object.`) }
  if (!record(node)) throw new Error(`${label}: enter a valid JSON object.`)
  try { shape(node); encodeSchema(ipld(node)) }
  catch { throw new Error(`${label}: invalid schema structure or DAG-JSON value.`) }
  return node
}

function names(node: Schema | null): Set<string> {
  const result = new Set<string>()
  if (!node) return result
  for (const part of [node.properties, node.optionalProperties]) {
    if (!record(part)) continue
    for (const key of Object.keys(part)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error('Field names are letters, digits and _, not starting with a digit.')
      if (result.has(key)) throw new Error('Config field names must be unique.')
      result.add(key)
    }
  }
  // Intersections can introduce declarations as well as root properties.
  if (Array.isArray(node.allOf)) for (const arm of node.allOf) if (record(arm)) for (const key of names(arm)) result.add(key)
  return result
}

// Desktop's backend uses Bun.Transpiler.scan(). Exact has no TS parser or Bun at runtime.
// Recognize normal top-level value exports without compiling or evaluating user code.
function hasDefaultExport(source: string): boolean {
  let i = source.startsWith('#!') ? source.indexOf('\n') + 1 || source.length : 0
  const tokens: string[] = []
  let nesting = 0
  const scan = (closing = '', template = false): void => {
    let last = ''
    let ended = false
    while (i < source.length) {
      const c = source[i++]!
      if (closing && c === closing) { ended = true; break }
      if (template) {
        if (c === '\\') i++
        else if (c === '$' && source[i] === '{') { i++; nesting++; scan('}'); nesting-- }
        continue
      }
      if (/\s/.test(c)) continue
      if (c === '/' && source[i] === '/') { while (i < source.length && !/[\r\n]/.test(source[i]!)) i++; continue }
      if (c === '/' && source[i] === '*') {
        const end = source.indexOf('*/', i + 1)
        if (end === -1) throw new Error('Unterminated comment')
        i = end + 2
        continue
      }
      let token = c
      if (c === '"' || c === "'") {
        const start = i
        let end = false
        while (i < source.length) {
          const next = source[i++]!
          if (next === '\\') i++
          else if (next === c) { end = true; break }
          else if (/[\r\n]/.test(next)) break
        }
        if (!end) throw new Error('Unterminated string')
        token = source.slice(start, i - 1) === 'default' ? '"default"' : '<string>'
      } else if (c === '`') {
        scan('`', true)
        token = '<template>'
      } else if (c === '/' && (!last || /^(?:[=([{!?:;,|&~+*%^<>-]|return|throw|yield|case|void|typeof|delete|in|of|await)$/.test(last))) {
        let inClass = false
        let end = false
        while (i < source.length) {
          const next = source[i++]!
          if (next === '\\') i++
          else if (next === '[') inClass = true
          else if (next === ']') inClass = false
          else if (next === '/' && !inClass) { end = true; break }
          else if (/[\r\n]/.test(next)) break
        }
        if (!end) throw new Error('Unterminated regex')
        while (i < source.length && /[a-z]/i.test(source[i]!)) i++
        token = '<regex>'
      } else if (/[A-Za-z_$\d]/.test(c)) {
        const mark = i - 1
        while (i < source.length && /[\w$]/.test(source[i]!)) i++
        token = source.slice(mark, i)
      } else if (c === '(' || c === '{' || c === '[') {
        // Keep the specifiers of an immediately following export list, not nested declarations.
        const exportList = nesting === 0 && c === '{' && last === 'export'
        if (nesting === 0) tokens.push(c)
        nesting += exportList ? 0 : 1
        scan(c === '(' ? ')' : c === '{' ? '}' : ']')
        nesting -= exportList ? 0 : 1
        token = c === '(' ? ')' : c === '{' ? '}' : ']'
      } else if (/[)\]}]/.test(c)) throw new Error('Unbalanced delimiter')
      if (nesting === 0) tokens.push(token)
      last = token
    }
    if (closing && !ended) throw new Error('Unclosed delimiter')
  }
  try { scan() } catch { return false }
  return tokens.some((token, index) => {
    if (token !== 'export' || ['.', '/', ':'].includes(tokens[index - 1] ?? '')) return false
    const next = tokens[index + 1]
    if (next === 'default') {
      return ![undefined, ';', '=', 'interface', 'type', 'declare', 'from', ',', '}', ':'].includes(tokens[index + 2])
    }
    if (next === '*') return tokens[index + 2] === 'as' && ['default', '"default"'].includes(tokens[index + 3] ?? '') && tokens[index + 4] === 'from'
    if (next !== '{') return false
    for (let j = index + 2; j < tokens.length && tokens[j] !== '}'; j++) {
      if (tokens[j] === 'as' && ['default', '"default"'].includes(tokens[j + 1] ?? '') &&
          [',', '}'].includes(tokens[j + 2] ?? '') && tokens[j - 2] !== 'type') return true
      if (tokens[j] === 'default' && ['{', ','].includes(tokens[j - 1] ?? '') && [',', '}'].includes(tokens[j + 1] ?? '')) return true
    }
    return false
  })
}

function validated(data: Definition) {
  if (!data.name.trim()) throw new Error('Enter a tool name.')
  const inputSchema = schema('inputSchema', data.inputSchema)
  const outputSchema = schema('outputSchema', data.outputSchema)
  const publicConfigSchema = schema('publicConfigSchema', data.publicConfigSchema)
  const privateConfigSchema = schema('privateConfigSchema', data.privateConfigSchema)
  const publicNames = names(publicConfigSchema)
  if ([...names(privateConfigSchema)].some(name => publicNames.has(name))) throw new Error('Public and private fields need different names.')
  if (bytes(data.source).length > maxSource) throw new Error('index.ts must be at most 256 KiB.')
  if (!hasDefaultExport(data.source)) throw new Error('index.ts must default-export the tool.')
  return {inputSchema, outputSchema, publicConfigSchema, privateConfigSchema}
}

// The existing signing transport only creates a folder with one file. Never silently drop siblings.
async function checkCodeFolder(at: Target, code: unknown) {
  if (!code) return
  const cid = ipfs(code)
  if (!cid) throw new Error('Could not verify the existing code folder.')
  const response = await fetch(`${at.server}/ipfs/${cid}.dagjson`, {
    headers: {Accept: 'application/vnd.ipld.dag-json'}, credentials: 'omit', redirect: 'error', exactTimeout: 15000,
  } as RequestInit)
  if (!response.ok || response.redirected) throw new Error('Could not verify the existing code folder.')
  const dag = await response.json()
  if (!Array.isArray(dag?.Links) || dag.Links.length !== 1 || dag.Links[0]?.Name !== 'index.ts')
    throw new Error('This code folder has additional files. Edit index.ts on desktop to keep them.')
}

function frozen<T>(node: T): Frozen<T> {
  if (node !== null && typeof node === 'object') {
    for (const child of Object.values(node)) frozen(child)
    Object.freeze(node)
  }
  return node as Frozen<T>
}

/** The caller must only offer draft Run in a live/unpinned context. The revision is content-bound
 * and scoped to the authorized account, gateway and address; never trust schema or code from UI. */
export async function readDraftSnapshot(server: string, ref: string, version: string, account: string, expected: string, store: SecretStore, storage: ToolEditStorage): Promise<ToolDraftSnapshot> {
  return ordered(async () => {
    if (!expected || !version) throw new Error('Open the current draft before running it.')
    const at = target(server, ref, account)
    await checkToolWriteAccess(at, store)
    const doc = await publication(at)
    const list = await rows(storage)
    const draft = list.find(row => scope(row) === scope(at))
    if (!draft || draft.receipt || unsaved.has(scope(at)) || doc.genesis !== draft.genesis ||
        !sameVersion(version, doc.version) || !sameVersion(draft.baseVersion, doc.version))
      throw new Error('The draft is not current and saved. Reopen its definition before running it.')
    const data = {...await definition(at, doc), ...draft.edits}
    if (revision(at, draft, data) !== expected) throw new Error('The draft has changed. Review its latest edits before running it.')
    return frozen({revision: expected, baseVersion: draft.baseVersion, source: data.source, ...validated(data)})
  })
}

export async function toolEditSession(args: ToolEditArgs, store: SecretStore, storage: ToolEditStorage): Promise<ToolEditReply> {
  const [owner, server, ref, version, live, account, operation, field, value, now] = args
  const empty: ToolEditReply = {owner, ...blank(), editable: false, dirty: false, error: '', conflict: false, uncertain: false, signer: '', revision: '', published: false}
  if (!owner || !server || !ref || !version) return empty
  if (!live) return empty
  return ordered(async () => {
    let at: Target
    let tip: Published
    try {
      at = target(server, ref, account)
      await checkToolWriteAccess(at, store)
      tip = await publication(at)
    } catch (cause) { return {...empty, error: message(cause)} }
    const authorized = {...empty, editable: true, signer: account}
    const key = scope(at)
    let draft: Draft | null = null
    let base: Definition | undefined
    let pending = false
    let conflict = false
    let confirmed = false
    let error = ''
    try {
      const list = await rows(storage).catch(cause => {
        // The current session can still display its last unsaved text on transient read failure.
        if (unsaved.has(key)) draft = unsaved.get(key) ?? null
        throw new Error(saveError)
      })
      draft = unsaved.has(key) ? unsaved.get(key) ?? null : list.find(row => scope(row) === key) ?? null
      const receipt = draft?.receipt
      pending = !!receipt
      if (receipt && ['load', 'retry', 'reconcile', 'publish'].includes(operation)) {
        const result = await checkToolPublication(receipt)
        if (result.kind === 'published') {
          confirmed = true
          await persist(storage, at, null).catch(() => { throw new Error('Published, but could not clear the local draft. Retry cleanup.') })
          draft = null
          pending = false
          tip = await publication(at)
        }
      }
      conflict = !!draft && (draft.genesis !== tip.genesis || !sameVersion(draft.baseVersion, tip.version))
      if (confirmed) return {...authorized, ...await definition(at, tip), published: true}
      if (operation === 'discard' && draft && !pending) {
        // Resolve first, so an unavailable published definition does not lose the draft.
        const current = await definition(at, tip)
        await persist(storage, at, null).catch(() => { throw new Error(saveError) })
        draft = null
        return {...authorized, ...current}
      }
      if (draft && draft.genesis !== tip.genesis) throw new Error(conflictError)
      const doc = draft && conflict ? await publication(at, draft.baseVersion) : tip
      if (draft && doc.genesis !== draft.genesis) throw new Error(conflictError)
      base = await definition(at, doc)
      if (pending) throw new Error(uncertainError)
      if (operation === 'edit') {
        if (!fields.includes(field as Field)) throw new Error('Unknown definition field.')
        if (!draft && !sameVersion(version, tip.version)) {
          conflict = true
          throw new Error(conflictError)
        }
        const name = field as Field
        const edits = {...draft?.edits}
        if (base[name] === value) delete edits[name]
        else edits[name] = value
        draft = {...at, baseVersion: doc.version, genesis: doc.genesis, edits}
        // An empty dirty overlay still needs a failed-write marker if removing it fails.
        unsaved.set(key, draft)
        await persist(storage, at, Object.keys(edits).length ? draft : null).catch(() => { throw new Error(saveError) })
        if (!Object.keys(edits).length) { draft = null; conflict = false }
      } else if (operation === 'retry') {
        if (unsaved.has(key)) {
          await persist(storage, at, draft && Object.keys(draft.edits).length ? draft : null).catch(() => { throw new Error(saveError) })
          if (draft && !Object.keys(draft.edits).length) { draft = null; conflict = false }
        }
      } else if (operation === 'reconcile' && draft && conflict) {
        // A stale page alone is not a review. The caller passes the separately reviewed version,
        // or invokes Reconcile from a page already displaying the current version.
        if (!sameVersion(value || version, tip.version)) throw new Error(`${conflictError} Review the current version first.`)
        const current = await definition(at, tip)
        const edits = {...draft.edits}
        for (const k of fields) {
          if (edits[k] === undefined) continue
          if (edits[k] === current[k]) delete edits[k]
          else if (current[k] !== base[k]) throw new Error(`${conflictError} Both versions changed ${k}. Review that field before reconciling.`)
        }
        const rebased: Draft = {...draft, baseVersion: tip.version, edits}
        await persist(storage, at, Object.keys(edits).length ? rebased : null).catch(() => { throw new Error(saveError) })
        draft = Object.keys(edits).length ? rebased : null
        base = current
        conflict = false
      } else if (operation === 'publish' && draft) {
        if (conflict || !sameVersion(version, tip.version)) { conflict = true; throw new Error(conflictError) }
        if (unsaved.has(key)) throw new Error(saveError)
        const values = validated({...base, ...draft.edits})
        const edits: ToolDefinitionEdits = {}
        for (const k of ['name', 'description', 'source'] as const) if (draft.edits[k] !== undefined) edits[k] = draft.edits[k]
        for (const k of schemas) if (draft.edits[k] !== undefined) edits[k] = values[k]
        if (edits.source !== undefined) await checkCodeFolder(at, doc.metadata.code)
        if (list.some(row => row.server === at.server && row.toolId === at.toolId && row.signerUid !== account && row.receipt))
          throw new Error('A previous publication is still awaiting confirmation.')
        const publishing = draft
        const result = await publishToolDefinition(at, {baseVersion: publishing.baseVersion, edits}, store, now, async receipt => {
          const staged = {...publishing, receipt}
          await persist(storage, at, staged).catch(() => { throw new Error('Could not save publication recovery information. Nothing was sent.') })
          draft = staged
          pending = true
        })
        if (result.kind === 'stale') { conflict = true; throw new Error(conflictError) }
        if (result.kind === 'uncertain') {
          pending = true
          if (!draft.receipt) {
            draft = {...draft, receipt: result.receipt}
            unsaved.set(key, draft)
            await persist(storage, at, draft).catch(() => { throw new Error(uncertainError) })
          }
          throw new Error(uncertainError)
        }
        confirmed = result.kind === 'published'
        await persist(storage, at, null).catch(() => { throw new Error(confirmed ? 'Published, but could not clear the local draft. Retry cleanup.' : saveError) })
        draft = null
        pending = false
        const current = await definition(at, await publication(at))
        return {...authorized, ...current, published: confirmed}
      } else if (!['load', 'publish', 'discard', 'reconcile'].includes(operation)) {
        throw new Error('Unknown definition operation.')
      }
      if (unsaved.has(key)) error = saveError
      else if (conflict) error = conflictError
    } catch (cause) {
      error = message(cause)
      // Publish does its own late authorization check; don't expose private text if access had changed.
      if (operation === 'publish' && !pending) {
        try { await checkToolWriteAccess(at, store) } catch (denied) { return {...empty, error: message(denied), published: confirmed} }
      }
      if (!base && draft && draft.genesis === tip.genesis && sameVersion(draft.baseVersion, tip.version)) {
        try { base = await definition(at, tip) } catch { /* keep draft overlay only */ }
      }
    }
    const data = {...(base ?? blank()), ...draft?.edits}
    if (confirmed) return {...authorized, error, published: true, uncertain: false}
    return {...authorized, ...data, dirty: !!draft, error, conflict, uncertain: pending,
      revision: draft && base && !pending && !conflict && !unsaved.has(key) ? revision(at, draft, data) : ''}
  })
}
