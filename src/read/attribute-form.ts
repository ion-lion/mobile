import {parseSeedAddress} from './address'
import {hmUrl, mediaUrl} from './ids'
import type {AttributeEdit, DocumentAttributesSession} from './document-attributes'

const primary = new Map([['name', 'Title'], ['summary', 'Summary'], ['icon', 'Icon'], ['cover', 'Cover']])
const reserved = new Set(['type', 'schema', 'schemaDefinition', 'attributesSchema', 'childAttributesSchema', '__proto__', 'constructor', 'prototype'])
type Metadata = Record<string, unknown>
const record = (v: unknown): v is Metadata => v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype
export const attributeId = (key: string[]) => key.map(encodeURIComponent).join('/')
export type AttributeRow = {id: string; key: string[]; label: string; kind: string; value: string; present: boolean; required: boolean; primary: boolean; preview: string}
export type FormEdit = {key: string[]; kind: string; value: string; removed: boolean}

export function attributeTarget(account: string, path: string, address: string, displayed: string) {
  const parsed = parseSeedAddress(address)
  const selector = parsed.kind === 'seed' ? parsed.target.version : undefined
  const pinned = selector?.kind === 'pinned'
  const matches = parsed.kind === 'seed' && (!('uid' in parsed.source) || parsed.source.uid === account) && parsed.target.path.join('/') === path && parsed.target.kind !== 'view' && parsed.target.kind !== 'record'
  return {historical: pinned, selector: pinned ? selector.value : '', viewed: displayed, latestUrl: hmUrl(path ? `${account}/${path}` : account), matches}
}

export function attributeRows(session: DocumentAttributesSession): AttributeRow[] {
  const rows: AttributeRow[] = []
  function walk(meta: Metadata, schema: any, prefix: string[] = []) {
    const props: Record<string, any> = schema?.properties ?? {}
    const keys = new Set([...(!prefix.length ? primary.keys() : []), ...Object.keys(meta), ...Object.keys(props)])
    for (const name of keys) {
      const value = Object.hasOwn(meta, name) ? meta[name] : undefined
      const prop = Object.hasOwn(props, name) ? props[name] : undefined
      const def = prop?.schema ?? prop?.value ?? prop
      const key = [...prefix, name]
      const label = (!prefix.length && primary.get(name)) || key.join(' › ')
      const type = typeof def?.type === 'string' ? def.type.replace(/^hm:\/\/hyper\.media\/(?:schema\/)?/, '') : ''
      const fmt = def?.format ?? type
      const group = record(value) || (value === undefined && type === 'struct')
      const kind = reserved.has(name) ? 'unknown' : group ? 'group' :
        value === undefined && prefix.length === 0 && primary.has(name) ? 'text' :
        type === 'boolean' || typeof value === 'boolean' ? 'boolean' :
        type === 'integer' || Number.isSafeInteger(value) ? 'integer' :
        fmt === 'date' ? 'date' : ['url','hm-url','ipfs-url','hm-profile'].includes(fmt) ? 'link' :
        typeof value === 'string' || (value === undefined && type === 'string') ? 'text' : 'unknown'
      const isPrimary = !prefix.length && primary.has(name)
      rows.push({id: attributeId(key), key, label, kind, value: group ? '' : value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value), present: value !== undefined, required: !!prop?.required || (!prefix.length && name === 'name'), primary: isPrimary, preview: isPrimary && ['icon','cover'].includes(name) && typeof value === 'string' ? mediaUrl(session.server, value, 'M') : ''})
      if (group && kind !== 'unknown') walk(record(value) ? value : {}, def, key)
    }
  }
  walk(session.metadata, session.schema)
  return [...rows.filter(r => r.primary), ...rows.filter(r => !r.primary)]
}

export function attributeValues(edits: FormEdit[]): AttributeEdit[] {
  return edits.map(({key, kind, value, removed}) => {
    const label = key.join(' › ')
    if (!key.length || key.some(k => !k.trim() || reserved.has(k))) throw new Error(`“${label}” can’t be edited here.`)
    if (removed) return {key, value: null}
    if (kind === 'boolean' && (value === 'false' || value === 'true')) return {key, value: value === 'true'}
    if (kind === 'integer') {
      if (!/^-?\d+$/.test(value.trim()) || !Number.isSafeInteger(Number(value))) throw new Error(`Enter a whole number for ${label}.`)
      return {key, value: Number(value)}
    }
    if (kind === 'date') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) throw new Error(`Enter a valid date for ${label}.`)
    } else if (kind === 'link') {
      if (!/^(https?|hm|ipfs):\/\/[^\s/]+[^\s]*$/i.test(value)) throw new Error(`Enter a valid link for ${label}.`)
    } else if (kind !== 'text') throw new Error(`“${label}” can’t be edited here.`)
    return {key, value}
  })
}
