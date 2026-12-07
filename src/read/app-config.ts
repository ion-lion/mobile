// App config declarations. Only resolved app-owned schemas go into the editor;
// published requirements and the host's key names are a separate, read-only flow.
import {CID} from 'multiformats/cid'

export type ConfigSchema = Record<string, unknown>
export type Visibility = 'public' | 'private'
export type ConfigSchemas = Record<Visibility, ConfigSchema | null>
export type ConfigRow = {id: string; name: string; description: string; kind: string; required: boolean; error: string}
export type ConfigRows = Record<Visibility, ConfigRow[]>

function map(x: unknown): x is ConfigSchema {
  return (
    !!x && typeof x === 'object' && (Object.getPrototypeOf(x) === null || Object.getPrototypeOf(x) === Object.prototype)
  )
}
const own = (x: object, key: string) => Object.prototype.hasOwnProperty.call(x, key)
const groups = ['public', 'private'] as const

/** Empty ref means absent, not failed. Invalid refs/blobs throw so they cannot become editable empty schemas. */
export function parseConfigSchemaRef(
  value: unknown,
):
  | {kind: 'none'}
  | {kind: 'inline'; schema: ConfigSchema}
  | {kind: 'cid'; cid: string}
  | {kind: 'document'; url: string} {
  if (value == null || value === '') return {kind: 'none'}
  if (map(value)) return {kind: 'inline', schema: readConfigSchema(value)}
  if (typeof value === 'string') {
    const ref = value.trim()
    // Leave version and authority intact for the caller's document resolver.
    if (/^hm:\/\/[^/?#\s]+(?:[/?#]|$)/.test(ref) || /^https?:\/\/[^/\s]+\/hm\/[^/?#\s]+(?:[/?#]|$)/.test(ref))
      return {kind: 'document', url: ref}
    const cid = ref.replace(/^ipfs:\/\//i, '')
    try {
      if (CID.parse(cid).code === 0x71) return {kind: 'cid', cid}
    } catch {
      /* not a DAG-CBOR CID */
    }
  }
  throw new Error('Invalid config schema reference.')
}

/** Pass the decoded DAG-CBOR value (not the GetCID response). Retain unknown keys, including a meta-schema link. */
export function readConfigSchema(value: unknown): ConfigSchema {
  if (!map(value) || (own(value, 'properties') && !map(value.properties))) throw new Error('Invalid config schema.')
  return value
}

// coreFieldTypeOptions / kindSchema in desktop schema/schema-editor.tsx.
export const CONFIG_KINDS = [
  'string',
  'hm-url',
  'account',
  'ipfs',
  'date',
  'date-time',
  'integer',
  'float',
  'boolean',
  'link',
  'bytes',
  'list',
  'struct',
  'map',
  'any',
  'union',
] as const
const url = (kind: string) => `hm://hyper.media/${kind}`
function kindSchema(kind: string): ConfigSchema {
  const any = {type: url('any')}
  switch (kind) {
    case 'hm-url':
      return {type: url('string'), format: 'hm-url'}
    case 'ipfs':
      return {type: url('string'), format: 'ipfs-url'}
    case 'list':
      return {type: url(kind), items: any}
    case 'map':
      return {type: url(kind), values: any}
    case 'struct':
      return {type: url(kind), properties: {}}
    case 'union':
      return {anyOf: [any]}
    default:
      if (CONFIG_KINDS.some((k) => k === kind)) return {type: url(kind)}
      throw new Error('Choose a supported field kind.')
  }
}
function kindOf(node: unknown): string {
  if (!map(node)) return 'custom'
  if (Array.isArray(node.anyOf)) return 'union'
  if (node.allOf || node.args || node.var) return 'custom'
  const ref = node.type ?? node.ref
  const name =
    typeof ref === 'string' ? ref.replace(/^hm:\/\/(?:hyper\.media|seed\.hyper\.media|example\.com)\//, '') : ''
  switch (node.format ?? name) {
    case 'ipfs-url':
    case 'ipfs':
      return 'ipfs'
    case 'hm-profile':
      return 'account'
    case 'hm-url':
      return 'hm-url'
    case 'date':
    case 'date-time':
      return String(node.format ?? name)
  }
  return CONFIG_KINDS.some((k) => k === name) ? name : 'custom'
}

function properties(schema: ConfigSchema | null): ConfigSchema {
  return (schema && (readConfigSchema(schema).properties as ConfigSchema)) || {}
}
const fieldId = (group: Visibility, name: string) => `${group}:${name}`
function rowOf(group: Visibility, name: string, entry: unknown, schema: ConfigSchema | null): ConfigRow {
  const wrapped = map(entry) && own(entry, 'value')
  return {
    id: fieldId(group, name),
    name,
    description: map(entry) && typeof entry.description === 'string' ? entry.description : '',
    kind: kindOf(wrapped ? entry.value : entry),
    required: wrapped ? entry.required === true : Array.isArray(schema?.required) && schema.required.includes(name),
    error: '',
  }
}
/** Rows contain neither property defaults nor the underlying schemas. Keep the original schemas for encoding. */
export function configRows(schemas: ConfigSchemas): ConfigRows {
  const rows = (g: Visibility) =>
    Object.entries(properties(schemas[g])).map(([name, entry]) => rowOf(g, name, entry, schemas[g]))
  return {public: rows('public'), private: rows('private')}
}

/** Match desktop's required Text starter. IDs survive renames; fresh ids cannot collide with published ids. */
export function newConfigRow(rows: ConfigRows): ConfigRow {
  const all = [...rows.public, ...rows.private]
  const names = new Set(all.map((r) => r.name)),
    ids = new Set(all.map((r) => r.id))
  let n = 1,
    i = 1
  while (names.has(n === 1 ? 'field' : `field${n}`)) n++
  while (ids.has(`new:${i}`)) i++
  return {
    id: `new:${i}`,
    name: n === 1 ? 'field' : `field${n}`,
    description: '',
    kind: 'string',
    required: true,
    error: '',
  }
}

/** Duplicates are illegal within and across the app's two lists (not against tools). Never trim a key into a different key. */
export function validateConfigRows(rows: ConfigRows): ConfigRows {
  const names = new Map<string, number>()
  for (const g of groups) for (const {name} of rows[g]) names.set(name, (names.get(name) ?? 0) + 1)
  const validate = (r: ConfigRow): ConfigRow => ({
    ...r,
    error: !r.name
      ? 'Enter a field name.'
      : !/^[A-Za-z_][A-Za-z0-9_]*$/.test(r.name)
        ? 'Use letters, digits and _, not starting with a digit.'
        : names.get(r.name)! > 1
          ? 'Field names must be unique across public and private fields.'
          : '',
  })
  return {public: rows.public.map(validate), private: rows.private.map(validate)}
}

/** Key omitted = leave its existing reference, null = clear it, map = store this schema and reference its CID. */
export function configSchemaChanges(before: ConfigSchemas, rows: ConfigRows): Partial<ConfigSchemas> {
  const valid = validateConfigRows(rows)
  const changes: Partial<ConfigSchemas> = {}
  for (const g of groups) {
    const base = before[g],
      props = properties(base)
    const out: [string, unknown][] = []
    const legacyRequired = new Map<string, string | null>()
    let changed = Object.keys(props).length !== valid[g].length
    for (const row of valid[g]) {
      if (row.error) throw new Error(row.error)
      const prefix = `${g}:`
      const oldName = row.id.startsWith(prefix) ? row.id.slice(prefix.length) : null
      if (oldName !== null && !own(props, oldName)) throw new Error('Field is not in the original schema.')
      const raw = oldName !== null ? props[oldName] : undefined
      const old = oldName !== null ? rowOf(g, oldName, raw, base) : null
      const wrapped = map(raw) && own(raw, 'value')
      const stripDefault = g === 'private' && map(raw) && own(raw, 'default')
      if (old && !wrapped) legacyRequired.set(old.name, row.required ? row.name : null)
      if (
        old &&
        row.name === old.name &&
        row.description === old.description &&
        row.kind === old.kind &&
        row.required === old.required &&
        !stripDefault
      ) {
        out.push([row.name, raw])
        continue
      }
      changed = true
      const value = old && row.kind === old.kind ? (wrapped ? raw.value : raw) : kindSchema(row.kind)
      // Historical unwrapped entries keep their original shape (including a root required list).
      if (old && !wrapped) {
        if (map(value)) {
          const entry = {...value}
          if (row.description !== old.description) setDescription(entry, row.description)
          if (stripDefault) delete entry.default
          out.push([row.name, entry])
        } else if (row.description !== old.description) {
          // A legacy bare literal needs a property wrapper to carry a field description.
          out.push([row.name, {value, ...(row.required ? {required: true} : {}), description: row.description}])
          legacyRequired.set(old.name, null)
        } else out.push([row.name, value])
      } else {
        const entry = wrapped ? {...raw, value} : ({value} as ConfigSchema)
        if (!old || row.required !== old.required) {
          if (row.required) entry.required = true
          else delete entry.required
        }
        if (!old || row.description !== old.description) setDescription(entry, row.description)
        if (stripDefault) delete entry.default
        out.push([row.name, entry])
      }
    }
    if (!changed) continue
    const next: ConfigSchema = {...(base ?? {type: url('struct')}), properties: Object.fromEntries(out)}
    // Retain unknown names in a legacy required array. Only change membership for edited/removed legacy properties.
    const required: unknown[] = []
    for (const key of Array.isArray(base?.required) ? base.required : []) {
      if (typeof key !== 'string' || !own(props, key) || (map(props[key]) && own(props[key], 'value')))
        required.push(key)
      else if (legacyRequired.get(key) != null) required.push(legacyRequired.get(key))
    }
    for (const name of legacyRequired.values()) if (name !== null && !required.includes(name)) required.push(name)
    if (Array.isArray(base?.required) || required.length) next.required = required
    // Removing the last field clears an ordinary struct. Keep an open/refined/custom root, even with no editable fields.
    const plainStruct =
      (next.type === url('struct') || next.type === 'struct' || next.type === undefined) &&
      Object.keys(next).every(
        (k) =>
          ['type', 'properties', 'schema'].includes(k) ||
          (k === 'required' && Array.isArray(next.required) && !next.required.length),
      )
    changes[g] = !out.length && plainStruct ? null : next
  }
  return changes
}
function setDescription(entry: ConfigSchema, text: string) {
  if (text.trim()) entry.description = text
  else delete entry.description
}

/** App first, then linked tools in link order; names only shadow in their own visibility group. Never feed merged rows back to the editor. */
export function effectiveConfigRows(app: ConfigRows, tools: readonly ConfigRows[]): ConfigRows {
  function merge(g: Visibility) {
    const seen = new Set<string>(),
      result: ConfigRow[] = []
    for (const source of [app, ...tools])
      for (const field of source[g]) {
        if (!seen.has(field.name)) {
          seen.add(field.name)
          result.push(field)
        }
      }
    return result
  }
  return {public: merge('public'), private: merge('private')}
}

/** [] means the host reported no set keys (also appropriate for confirmed no run); null means unknown. */
export function missingConfig(
  rows: ConfigRows,
  publicValues: Record<string, unknown>,
  privateKeys: readonly string[] | null,
): {public: string[]; private: string[] | null} {
  const keys = privateKeys === null ? null : new Set(privateKeys)
  return {
    public: rows.public
      .filter(
        (f) =>
          f.required && (!own(publicValues, f.name) || publicValues[f.name] == null || publicValues[f.name] === ''),
      )
      .map((f) => f.name),
    private: keys === null ? null : rows.private.filter((f) => f.required && !keys.has(f.name)).map((f) => f.name),
  }
}
