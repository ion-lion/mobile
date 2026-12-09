import type {DocItem, HMBlockNode} from './markdown'

export const noCollection = {collectionQuery: '', collectionLayout: '', collectionBanner: false, collectionColumns: [] as string[]}

/** Desktop derives a collection from its single top-level self Query, not from metadata.type. */
export function collectionOf(content: HMBlockNode[], uid: string, path: string[]) {
  const block = content.length === 1 ? content[0]?.block : null
  if (block?.type !== 'Query') return noCollection
  const attrs = block.attributes ?? {}
  const query = attrs.query ?? {}
  const includes = query.includes ?? []
  if (!Array.isArray(includes) || includes.length > 1) return noCollection
  const include = includes[0]
  const target = path.join('/')
  if (includes.length && (!include || typeof include !== 'object' ||
      !((!include.space && !include.path) || (include.space === uid && String(include.path ?? '').replace(/^\//, '') === target)))) return noCollection
  const columns: unknown = attrs.table?.columns
  return {
    collectionQuery: JSON.stringify({...query, includes: [{space: uid, path: target ? `/${target}` : '', mode: include?.mode ?? 'Children'}]}),
    collectionLayout: ['Card', 'List', 'Table'].includes(attrs.style) ? attrs.style as string : 'Card',
    collectionBanner: attrs.banner === true,
    collectionColumns: Array.isArray(columns) ? [...new Set(columns.flatMap((c) =>
      c?.visible === true && typeof c.id === 'string' ? c.id === 'tags' ? ['tags'] : c.id.startsWith('metadata:') && c.id.length > 9 ? [c.id.slice(9)] : [] : [],
    ))] : [],
  }
}

type Value = string | number | boolean
export type CollectionResult = {rows: {item: DocItem; attributes: string}[]; limit: number; error: string}
const excluded = new Set(['name', 'summary', 'title', 'updated', 'icon', 'cover', 'siteUrl', 'displayPublishTime', 'theme', 'showOutline'])
const collator = new Intl.Collator(undefined, {sensitivity: 'base', numeric: false})
const valuesOf = (value: unknown): Value[] => [...new Set((Array.isArray(value) ? value : [value]).filter((v): v is Value =>
  typeof v === 'string' ? v.trim() !== '' : typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)),
))]
const compare = (a: Value, b: Value) => typeof a === 'number' && typeof b === 'number' ? a - b :
  typeof a === 'boolean' && typeof b === 'boolean' ? Number(a) - Number(b) : collator.compare(String(a), String(b))
const byAddress = (a: string, b: string) => a === b ? 0 : a < b ? -1 : 1
const labelOf = (v: Value) => typeof v === 'boolean' ? v ? 'True' : 'False' : String(v)

// Parse each row once per index. Exact may deserialize the resource argument anew, so bound the
// work per evaluation and do not recompute or transport it when only the render window grows.
export function collectionView(result: CollectionResult, search: string, selections: string[], key: string, descending: boolean, shown: number, columns: string[]) {
  const keys = new Map<string, Set<string>>()
  const rows = result.rows.map(({item, attributes}) => {
    const metadata: Record<string, unknown> = JSON.parse(attributes)
    const fields = new Map<string, Value[]>()
    for (const [name, raw] of Object.entries(metadata)) {
      const values = valuesOf(raw)
      if (!values.length) continue
      fields.set(name, values)
      if (excluded.has(name)) continue
      const types = keys.get(name) ?? new Set<string>()
      keys.set(name, types)
      for (const v of values) types.add(typeof v)
    }
    return {item, fields}
  })
  const active = new Map<string, Map<string, Value>>()
  for (const token of selections) {
    try {
      const [name, value] = JSON.parse(token)
      if (typeof name !== 'string' || !valuesOf(value).includes(value) || excluded.has(name)) continue
      const group = active.get(name) ?? new Map<string, Value>()
      group.set(token, value)
      active.set(name, group)
    } catch { /* ignore malformed local selection */ }
  }
  const counts = new Map<string, Map<string, {value: string; label: string; count: number}>>()
  for (const name of [...new Set([...keys.keys(), ...active.keys()])].sort(collator.compare)) {
    const group = new Map()
    for (const [value, v] of active.get(name) ?? []) group.set(value, {value, label: labelOf(v), count: 0})
    counts.set(name, group)
  }
  const needle = search.trim().toLocaleLowerCase()
  const matching = []
  for (const row of rows) {
    if (needle && ![row.item.title, row.item.summary].some((s) => s.toLocaleLowerCase().includes(needle))) continue
    let missed: string | undefined
    let multiple = false
    for (const [name, group] of active) {
      if (row.fields.get(name)?.some((v) => group.has(JSON.stringify([name, v])))) continue
      if (missed !== undefined) { multiple = true; break }
      missed = name
    }
    if (multiple) continue
    if (missed === undefined) matching.push(row)
    for (const [name, values] of row.fields) {
      if (missed !== undefined && missed !== name) continue
      const group = counts.get(name)
      if (!group) continue
      for (const v of values) {
        const value = JSON.stringify([name, v])
        const choice = group.get(value) ?? {value, label: labelOf(v), count: 0}
        choice.count++
        group.set(value, choice)
      }
    }
  }
  const sortKeys = ['updated', 'title', ...[...keys].filter(([, types]) => types.size === 1).map(([name]) => name).sort(collator.compare)]
  const sortValue = (r: typeof rows[number]) => key === 'updated' ? r.item.at || undefined : key === 'title' ? r.item.title : r.fields.get(key)?.[0]
  if (shown > 0) matching.sort((a, b) => {
    const x = sortValue(a), y = sortValue(b)
    const order = x === undefined ? y === undefined ? 0 : 1 : y === undefined ? -1 : compare(x, y) * (descending ? -1 : 1)
    return order || byAddress(a.item.id, b.item.id)
  })
  const total = matching.length
  // Desktop measures matches before the author limit; the limit caps displayed results after
  // reader narrowing and sorting. Never send a limit to the membership-fetching request.
  return {
    total,
    sortKeys,
    facets: [...counts].filter(([, choices]) => choices.size > 0).map(([name, choices]) => ({
      key: name,
      choices: [...choices.values()].sort((a, b) => collator.compare(a.label, b.label) || byAddress(a.value, b.value)),
    })),
    rows: matching.slice(0, result.limit > 0 ? Math.min(result.limit, shown) : shown).map(({item, fields}) => ({
      item, cells: columns.map((name) => fields.get(name)?.map(labelOf).join(', ') ?? ''),
    })),
  }
}
