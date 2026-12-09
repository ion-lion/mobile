import {CID} from 'multiformats/cid'
import {parseSeedAddress} from './address'
import {apiUrl} from './client'
import {decodeEnvelope} from './superjson'

export type ToolField = {
  name: string
  description: string
  required: boolean
  kind: string
  choices: string[]
  initial: string
}
export type ToolEdit = {name: string; value: string}

type Data = Record<string, unknown>
type Scalar = string | number | boolean | null
type Kind =
  | 'string'
  | 'integer'
  | 'float'
  | 'boolean'
  | 'null'
  | 'struct'
  | 'map'
  | 'list'
  | 'any'
  | 'union'
  | 'literal'
type Rule = {
  kind: Kind
  check: (value: unknown, path: string) => string | undefined
  literals?: Scalar[]
  fields?: Property[]
  open?: boolean
}
type Property = {name: string; required: boolean; description: string; rule: Rule; defaultValue: unknown}

// Contract receives only the display fields. Validate against the original JS-side form,
// never against a deserialized or client-supplied description of the rules.
const validation = new WeakMap<ToolField, {property: Property; choices: Map<string, Scalar>; kind: string}>()
const core = 'hm://hyper.media/'
const maxDepth = 32
const maxText = 128 * 1024
const datePattern = '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'
const dateTimePattern =
  '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](\\.[0-9]+)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$'
const builtins = new Map<string, Data>([
  ...['null', 'boolean', 'integer', 'float', 'string', 'list', 'map', 'struct'].map((kind): [string, Data] => [
    kind,
    {type: core + kind},
  ]),
  ['page-input', {type: core + 'struct', properties: {}}],
  ['any', {}],
  ['none', {anyOf: []}],
  ...['hm-url', 'ipfs-url', 'url'].map((name): [string, Data] => [name, {type: core + 'string', format: name}]),
  ['date', {type: core + 'string', format: 'date', pattern: datePattern}],
  ['date-time', {type: core + 'string', format: 'date-time', pattern: dateTimePattern}],
])

function record(value: unknown): value is Data {
  return value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype
}

function safeName(key: string) {
  // No inherited-property lookup, prototype setters or DAG-JSON special envelope keys.
  return (
    key.length > 0 &&
    key.length <= 256 &&
    !/[\x00-\x1f\x7f]/.test(key) &&
    key !== '/' &&
    key !== 'prototype' &&
    !Object.hasOwn(Object.prototype, key)
  )
}

function unsupported(path: string, reason: string): never {
  throw new Error(`${path}: ${reason}`)
}

function shape(obj: Data, allowed: readonly string[], path: string) {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) unsupported(path, `unsupported schema key ${JSON.stringify(key)}`)
  }
  for (const key of ['description', 'name', 'format', 'target']) {
    if (Object.hasOwn(obj, key) && typeof obj[key] !== 'string') unsupported(path, `${key} must be a string`)
  }
}

function scalar(value: unknown): value is Scalar {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value)))
  )
}

// Validate the JSON representation before applying a rule (including unconstrained nodes).
function jsonValue(value: unknown, depth = 0): boolean {
  if (depth > maxDepth) return false
  if (scalar(value)) return true
  if (Array.isArray(value)) return value.every(item => jsonValue(item, depth + 1))
  return record(value) && Object.entries(value).every(([key, child]) => safeName(key) && jsonValue(child, depth + 1))
}

function cidRef(text: string): string | undefined {
  const match = /^(?:ipfs:\/\/)?([a-zA-Z0-9]+)$/i.exec(text)
  if (match) {
    try {
      const cid = CID.parse(match[1]!)
      if (cid.code === 0x71) return cid.toString()
    } catch {
      /* not a DAG-CBOR CID */
    }
  }
}

function gateway(server: string): string {
  const text = server.trim()
  if (!/^https?:\/\//i.test(text) || /[\s\\?#]/.test(text)) throw new Error('Invalid schema gateway.')
  const url = new URL(text)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.username || url.password || (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) {
    throw new Error('Use an HTTPS schema gateway without credentials.')
  }
  return url.href.replace(/\/+$/, '')
}

async function gatewayRead(base: string, endpoint: string, params: Record<string, string>): Promise<unknown> {
  const response = await fetch(apiUrl(base, endpoint, params), {
    headers: {Accept: 'application/json'},
    credentials: 'omit',
    redirect: 'error',
    exactTimeout: 15_000,
  } as RequestInit)
  if (!response.ok || response.redirected) throw new Error(`Could not read the tool schema (${response.status}).`)
  const body = await response.text()
  if (body.length > maxText) throw new Error('The tool schema response is too large.')
  return decodeEnvelope(JSON.parse(body))
}

function schemaLoader(server: string) {
  const cache = new Map<string, Promise<unknown>>()
  let base: string | undefined
  function read(endpoint: string, params: Record<string, string>) {
    base ??= gateway(server)
    return gatewayRead(base, endpoint, params)
  }
  function once(key: string, fetchValue: () => Promise<unknown>): Promise<unknown> {
    const already = cache.get(key)
    if (already) return already
    if (cache.size >= 16) throw new Error('Too many tool schema references.')
    const next = fetchValue()
    cache.set(key, next)
    return next
  }
  function blob(cid: string) {
    return once(`ipfs://${cid}`, async () => {
      const result = await read('GetCID', {cid})
      if (!record(result) || !record(result.value)) throw new Error('The tool schema blob must contain a map.')
      const {schema, ...node} = result.value
      if (Object.hasOwn(result.value, 'schema')) {
        if (
          typeof schema !== 'string' &&
          !(
            record(schema) &&
            Object.keys(schema).length === 1 &&
            typeof schema['/'] === 'string' &&
            cidRef(schema['/'])
          )
        )
          throw new Error('Invalid tool schema self-description.')
      }
      return node
    })
  }
  return async (ref: string): Promise<{key: string; node: unknown}> => {
    const name = ref.startsWith(core) ? ref.slice(core.length) : ref
    if (builtins.has(name)) return {key: core + name, node: builtins.get(name)}
    const cid = cidRef(ref)
    if (cid) return {key: `ipfs://${cid}`, node: await blob(cid)}
    // A pasted /hm/<uid>/… link is an identifier, not a fetch origin. Never send
    // requests to hosts selected by the schema or follow arbitrary web/IPFS URLs.
    const address = parseSeedAddress(ref)
    if (
      address.kind !== 'seed' ||
      !('uid' in address.source) ||
      address.rawQuery !== null ||
      address.rawFragment !== null ||
      (address.target.kind !== 'publication' && address.target.kind !== 'resource')
    ) {
      throw new Error('Unsupported tool schema reference (expected a Seed document or DAG-CBOR CID).')
    }
    const key = `hm://${address.source.uid}${address.target.path.map(part => `/${encodeURIComponent(part)}`).join('')}`
    const node = await once(key, async () => {
      const result = await read('Resource', {id: key})
      const def =
        record(result) && result.type === 'document' && record(result.document) && record(result.document.metadata)
          ? result.document.metadata.schemaDefinition
          : undefined
      const definitionCid = typeof def === 'string' && cidRef(def)
      if (!definitionCid) throw new Error('The tool schema document has no DAG-CBOR schemaDefinition.')
      return blob(definitionCid)
    })
    return {key, node}
  }
}

function bounds(node: Data, min: string, max: string, path: string, nonnegative = false): [number, number] {
  for (const key of [min, max]) {
    if (!Object.hasOwn(node, key)) continue
    const n = node[key]
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || (nonnegative && n < 0)) {
      unsupported(path, `${key} must be a ${nonnegative ? 'nonnegative ' : ''}safe integer`)
    }
  }
  const low = (node[min] as number | undefined) ?? -Infinity
  const high = (node[max] as number | undefined) ?? Infinity
  if (low > high) unsupported(path, `${min} exceeds ${max}`)
  return [low, high]
}

function pattern(source: unknown, path: string): RegExp {
  if (typeof source !== 'string' || source.length > 256) unsupported(path, 'unsupported pattern')
  if (source !== datePattern && source !== dateTimePattern) {
    // Do not run unrestricted publisher-supplied regex on the mobile UI thread.
    // Allow simple atoms/classes with at most one repetition; unbounded scans
    // require a start anchor. No groups, alternation, lookaround or backrefs.
    let rest = source.startsWith('^') ? source.slice(1) : source
    let repeated = false
    while (rest && rest !== '$') {
      const atom =
        /^(?:\\[dDsSwWbBfnrtv.^$*+?()[\]{}|\\/-]|\[(?:\\[dDsSwWfnrtv.^$*+?()[\]{}|\\/-]|[^\]\\[])+\]|[^\\^$*+?()[\]{}|])/.exec(
          rest,
        )
      if (!atom) unsupported(path, 'unsupported pattern syntax')
      rest = rest.slice(atom[0].length)
      const count = /^(?:([?+*])|\{(\d{1,2})(?:(,)(\d{0,2}))?\})/.exec(rest)
      if (!count) continue
      const unbounded = count[1] === '+' || count[1] === '*' || (count[3] && !count[4])
      if (repeated || (unbounded && !source.startsWith('^'))) unsupported(path, 'unsupported pattern repetition')
      repeated = true
      rest = rest.slice(count[0].length)
    }
  }
  try {
    return new RegExp(source)
  } catch {
    return unsupported(path, 'malformed pattern')
  }
}

function compiler(load: ReturnType<typeof schemaLoader>) {
  let nodes = 0
  async function compile(value: unknown, path: string, refs: string[] = [], depth = 0): Promise<Rule> {
    if (++nodes > 512 || depth > maxDepth) unsupported(path, 'tool schema is too complex')
    const child = (value: unknown, at: string) => compile(value, at, refs, depth + 1)
    const literal = (expected: Scalar): Rule => ({
      kind: 'literal',
      literals: [expected],
      check: (data, at) => (data === expected ? undefined : `${at}: expected ${JSON.stringify(expected)}`),
    })
    if (scalar(value)) return literal(value)
    if (!record(value)) return unsupported(path, 'expected a Hypermedia schema node')
    if (!Object.keys(value).length) return {kind: 'any', check: () => undefined}
    if (Object.hasOwn(value, 'value')) {
      shape(value, ['value', 'description'], path)
      if (!scalar(value.value)) return unsupported(path, 'unsupported literal (expected a JSON scalar)')
      return literal(value.value)
    }
    if (Object.hasOwn(value, 'anyOf')) {
      shape(value, ['anyOf', 'description', 'name'], path)
      if (!Array.isArray(value.anyOf)) return unsupported(path, 'anyOf must be a list')
      const arms: Rule[] = []
      for (const item of value.anyOf) arms.push(await child(item, `${path}.anyOf[${arms.length}]`))
      return {
        kind: 'union',
        literals: arms.every(arm => arm.literals) ? arms.flatMap(arm => arm.literals!) : undefined,
        check: (data, at) =>
          arms.some(arm => !arm.check(data, at)) ? undefined : `${at}: does not match any allowed variant`,
      }
    }
    const coreKind = typeof value.type === 'string' && value.type.startsWith(core) ? value.type.slice(core.length) : ''
    const kind = (
      ['string', 'integer', 'float', 'boolean', 'null', 'struct', 'map', 'list'].includes(coreKind) ? coreKind : ''
    ) as Kind | ''
    if (!kind) {
      const ref = Object.hasOwn(value, 'type') ? value.type : value.ref
      shape(value, [Object.hasOwn(value, 'type') ? 'type' : 'ref', 'description', 'name'], path)
      if (typeof ref !== 'string' || !/^(hm|ipfs):\/\//.test(ref))
        return unsupported(path, 'unsupported Hypermedia schema type')
      const loaded = await load(ref)
      if (refs.includes(loaded.key)) return unsupported(path, 'cyclic schema reference')
      return compile(loaded.node, path, [...refs, loaded.key], depth + 1)
    }
    const keys = ['type', 'description', 'name']
    if (kind === 'struct' || kind === 'map') {
      shape(value, [...keys, 'values', ...(kind === 'struct' ? ['properties'] : [])], path)
      const fields: Property[] = []
      const named = Object.hasOwn(value, 'properties')
      if (named) {
        if (!record(value.properties)) return unsupported(path, 'properties must be a map')
        for (const [name, entry] of Object.entries(value.properties)) {
          const at = `${path}.${name}`
          if (!safeName(name) || !record(entry) || !Object.hasOwn(entry, 'value'))
            unsupported(at, 'invalid property declaration')
          shape(entry, ['value', 'description', 'required', 'default'], at)
          if (Object.hasOwn(entry, 'required') && typeof entry.required !== 'boolean')
            unsupported(at, 'required must be true or false')
          const rule = await child(entry.value, at)
          if (Object.hasOwn(entry, 'default') && (!jsonValue(entry.default) || rule.check(entry.default, at))) {
            unsupported(at, 'default does not match the property schema')
          }
          fields.push({
            name,
            required: entry.required === true,
            description: (entry.description as string | undefined) ?? '',
            rule,
            defaultValue: entry.default,
          })
        }
      }
      const extra = Object.hasOwn(value, 'values') ? await child(value.values, `${path}.values`) : undefined
      const byName = new Map(fields.map(field => [field.name, field]))
      const open = !named || extra !== undefined
      return {
        kind,
        fields,
        open,
        check: (data, at) => {
          if (!record(data)) return `${at}: expected an object`
          for (const field of fields) {
            if (field.required && !Object.hasOwn(data, field.name)) return `${at}.${field.name}: required`
          }
          for (const [key, val] of Object.entries(data)) {
            const rule = byName.get(key)?.rule ?? extra
            if (!rule && !open) return `${at}.${key}: unexpected property`
            const error = rule?.check(val, `${at}.${key}`)
            if (error) return error
          }
        },
      }
    }
    if (kind === 'list') {
      shape(value, [...keys, 'items', 'minItems', 'maxItems'], path)
      const [min, max] = bounds(value, 'minItems', 'maxItems', path, true)
      const item = Object.hasOwn(value, 'items') ? await child(value.items, `${path}.items`) : undefined
      return {
        kind,
        check: (data, at) => {
          if (!Array.isArray(data)) return `${at}: expected a list`
          if (data.length < min || data.length > max) return `${at}: list length is outside the allowed bounds`
          if (item)
            for (let i = 0; i < data.length; i++) {
              const error = item.check(data[i], `${at}[${i}]`)
              if (error) return error
            }
        },
      }
    }
    if (kind === 'string') {
      shape(value, [...keys, 'minLength', 'maxLength', 'pattern', 'format', 'target'], path)
      const [min, max] = bounds(value, 'minLength', 'maxLength', path, true)
      const regex = Object.hasOwn(value, 'pattern') ? pattern(value.pattern, path) : undefined
      return {
        kind,
        check: (data, at) => {
          if (typeof data !== 'string') return `${at}: expected a string`
          const length = [...data].length
          if (length < min || length > max) return `${at}: string length is outside the allowed bounds`
          if (regex && !regex.test(data)) return `${at}: does not match the required pattern`
        },
      }
    }
    if (kind === 'integer' || kind === 'float') {
      shape(value, [...keys, 'minimum', 'maximum'], path)
      const [min, max] = bounds(value, 'minimum', 'maximum', path)
      return {
        kind,
        check: (data, at) => {
          if (
            typeof data !== 'number' ||
            !Number.isFinite(data) ||
            (kind === 'integer' && !Number.isSafeInteger(data))
          ) {
            return `${at}: expected a ${kind === 'integer' ? 'safe integer' : 'finite number'}`
          }
          if (data < min || data > max) return `${at}: number is outside the allowed bounds`
        },
      }
    }
    shape(value, keys, path)
    return {
      kind,
      check: (data, at) =>
        (kind === 'null' ? data === null : typeof data === 'boolean') ? undefined : `${at}: expected ${kind}`,
    }
  }
  return compile
}

/** Load a published Seed HM struct. An unavailable/unsupported schema is not an empty form. */
export async function loadToolForm(server: string, schemaRef: string): Promise<ToolField[]> {
  const ref = schemaRef.trim()
  if (schemaRef === '') return []
  if (!ref) throw new Error('Invalid tool schema reference.')
  const load = schemaLoader(server)
  const {key, node} = await load(ref)
  const root = await compiler(load)(node, '$', [key])
  return toolFieldsForRoot(root)
}

export async function loadDraftToolForm(server: string, schema: unknown): Promise<ToolField[]> {
  if (schema === null) return []
  return toolFieldsForRoot(await compiler(schemaLoader(server))(schema, '$', []))
}

export async function checkDraftOutput(server: string, schema: unknown, value: unknown): Promise<string> {
  if (schema === null) return ''
  try { return (await compiler(schemaLoader(server))(schema, '$', [])).check(value, 'Output') || '' }
  catch (cause) { return cause instanceof Error ? cause.message : 'Unsupported output schema.' }
}

function toolFieldsForRoot(root: Rule): ToolField[] {
  if (root.kind !== 'struct' || root.open)
    throw new Error('Tool input must be a closed Hypermedia struct with properties.')
  if (root.fields!.length > 48) throw new Error('This tool has too many fields to render on mobile.')
  return root.fields!.map(property => {
    const {rule, name, required, description, defaultValue} = property
    const literals = [...new Set(rule.literals ?? (rule.kind === 'null' ? [null] : []))]
    const labels = literals.map(value => (typeof value === 'string' && value !== '' ? value : JSON.stringify(value)))
    const uniqueLabels = new Set(labels).size === labels.length
    const choices = new Map<string, Scalar>(
      literals.map((value, i) => [uniqueLabels ? labels[i]! : JSON.stringify(value), value]),
    )
    const file = rule.kind === 'struct' && !rule.open && rule.fields?.length === 3 &&
      ['data', 'mimeType', 'name'].every(key => rule.fields!.some(f => f.name === key && f.rule.kind === 'string'))
    const kind = file ? 'file' : choices.size
      ? 'choice'
      : ['string', 'integer', 'float', 'boolean'].includes(rule.kind)
        ? rule.kind
        : 'json'
    let initial = ''
    if (defaultValue !== undefined && kind !== 'file') {
      if (kind === 'choice') initial = [...choices].find(([, value]) => value === defaultValue)?.[0] ?? ''
      else initial = kind === 'string' ? (defaultValue as string) : JSON.stringify(defaultValue)
    }
    const field = {name, required, description, kind, choices: [...choices.keys()], initial}
    validation.set(field, {property, choices, kind})
    return field
  })
}

/** Absent edits are omitted. Defaults initialize the UI, not the submitted object. */
export function validateToolInput(
  fields: ToolField[],
  edits: ToolEdit[],
): {input: Record<string, unknown>; errors: string[]; missing: boolean} {
  const input: Record<string, unknown> = {}
  const errors: string[] = []
  let missing = false
  const byName = new Map<string, string>()
  for (const {name, value} of edits) {
    if (byName.has(name)) errors.push(`${name}: duplicate edit`)
    else if (typeof value !== 'string') errors.push(`${name}: expected a text edit`)
    else byName.set(name, value)
  }
  for (const field of fields) {
    const entry = validation.get(field)
    if (!entry) {
      errors.push('The tool form is unavailable. Reload the schema.')
      continue
    }
    const {
      property: {name, required, rule},
      choices,
      kind,
    } = entry
    const text = byName.get(name)
    byName.delete(name)
    if (text === undefined) {
      if (required) {
        missing = true
        errors.push(`${name}: required`)
      }
      continue
    }
    try {
      if (text.length > (kind === 'file' ? 6 * 1024 * 1024 : maxText)) throw new Error('input is too large')
      let value: unknown = text
      if (kind === 'choice') {
        if (!choices.has(text)) throw new Error('choose an allowed value')
        value = choices.get(text)
      } else if (kind === 'boolean') {
        if (text !== 'true' && text !== 'false') throw new Error('enter true or false')
        value = text === 'true'
      } else if (kind === 'integer' || kind === 'float') {
        if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text.trim())) throw new Error('enter a number')
        value = Number(text)
      } else if (kind === 'json' || kind === 'file') {
        try {
          value = JSON.parse(text)
        } catch {
          throw new Error('enter valid JSON')
        }
      }
      if (!jsonValue(value)) throw new Error('unsupported JSON value (number, key or nesting depth)')
      const error = rule.check(value, name)
      if (error) errors.push(error)
      else input[name] = value
    } catch (error) {
      errors.push(`${name}: ${error instanceof Error ? error.message : 'invalid input'}`)
    }
  }
  for (const name of byName.keys()) errors.push(`${name}: unknown field`)
  return {input, errors, missing}
}
