import {expect, test} from 'bun:test'
import {
  CONFIG_KINDS,
  configRows,
  configSchemaChanges,
  effectiveConfigRows,
  missingConfig,
  newConfigRow,
  parseConfigSchemaRef,
  readConfigSchema,
  validateConfigRows,
  type ConfigSchemas,
} from '../app-config'

const empty: ConfigSchemas = {public: null, private: null}
const url = (k: string) => `hm://hyper.media/${k}`
const struct = (properties: Record<string, unknown>) => ({type: url('struct'), properties})
const text = {value: {type: url('string')}, required: true}
const cid = 'bafyreifyb5pr4nloorig567ukdxyalwjusek3vavwre7d22kzpz5iflerm'

test('classifies bindings without loading a schema or losing a pinned version', () => {
  for (const ref of ['', null, undefined]) expect(parseConfigSchemaRef(ref)).toEqual({kind: 'none'})
  for (const ref of [cid, `ipfs://${cid}`]) expect(parseConfigSchemaRef(ref)).toEqual({kind: 'cid', cid})
  for (const url of [`hm://acct/types/settings?v=${cid}`, `https://site.test/hm/acct/settings?v=${cid}`]) {
    expect(parseConfigSchemaRef(url)).toEqual({kind: 'document', url})
  }
  const schema = struct({field: text})
  expect(parseConfigSchemaRef(schema)).toEqual({kind: 'inline', schema})
  for (const ref of [false, [], 'ipfs://invalid', ' ']) expect(() => parseConfigSchemaRef(ref)).toThrow()
  for (const blob of [null, [], 'bad', {properties: []}]) expect(() => readConfigSchema(blob)).toThrow()
})

test('rows contain only declaration controls, not defaults or source schemas', () => {
  const before = {
    public: struct({mode: {...text, default: 'example'}}),
    private: struct({TOKEN: {...text, default: 'fixture'}}),
  }
  const rows = configRows(before)
  expect(rows.private).toEqual([
    {id: 'private:TOKEN', name: 'TOKEN', kind: 'string', description: '', required: true, error: ''},
  ])
  expect(configSchemaChanges(before, rows)).toEqual({private: struct({TOKEN: text})})
  expect(before.private.properties.TOKEN).toEqual({...text, default: 'fixture'})
})

test('changes are sparse: preserve typed/custom/nested schema content through rename, description and required edits', () => {
  const custom = {
    value: {allOf: [{type: 'hm://acct/myType'}, {type: url('struct'), values: {var: 'T'}}]},
    default: 0,
    description: 'original',
    extra: {source: 'legacy'},
    required: false,
  }
  const publicSchema = {
    ...struct({source: custom, flag: {value: false}, nested: {value: {type: url('list'), items: {var: 'T'}}}}),
    values: {type: url('any')},
    schema: {'/': cid},
    params: {T: {}},
  }
  const before = {public: publicSchema, private: null}
  const rows = configRows(before)
  expect(rows.public.map((r) => r.kind)).toEqual(['custom', 'custom', 'list'])
  expect(configSchemaChanges(before, rows)).toEqual({})
  const renamed = {...rows.public[0]!, name: 'destination', required: true, description: 'new'}
  const changes = configSchemaChanges(before, {...rows, public: [renamed, ...rows.public.slice(1)]})
  expect(changes).toEqual({
    public: {
      ...publicSchema,
      properties: {
        destination: {...custom, required: true, description: 'new'},
        flag: publicSchema.properties.flag,
        nested: publicSchema.properties.nested,
      },
    },
  })
  expect(publicSchema.properties.source).toEqual(custom)
})

test('changing kind replaces only the value schema of the chosen property; clear only an emptied plain struct', () => {
  const before = {public: struct({file: {...text, description: 'A file', extension: 1}}), private: null}
  const rows = configRows(before)
  rows.public[0]!.kind = 'ipfs'
  expect(configSchemaChanges(before, rows)).toEqual({
    public: struct({
      file: {
        value: {type: url('string'), format: 'ipfs-url'},
        required: true,
        description: 'A file',
        extension: 1,
      },
    }),
  })
  expect(configSchemaChanges(before, configRows(empty))).toEqual({public: null})
  const open = {...before.public, values: {type: url('string')}}
  expect(configSchemaChanges({...before, public: open}, configRows(empty))).toEqual({public: {...open, properties: {}}})
  expect(configSchemaChanges({public: {anyOf: []}, private: null}, configRows(empty))).toEqual({})
})

test('new field ids and names are distinct; each core picker choice writes the desktop schema shape', () => {
  const rows = configRows(empty)
  for (const kind of CONFIG_KINDS) rows.public.push({...newConfigRow(rows), kind})
  expect(rows.public[0]!.name).toBe('field')
  expect(rows.public[1]!.name).toBe('field2')
  expect(new Set(rows.public.map((r) => r.id)).size).toBe(CONFIG_KINDS.length)
  const schema = configSchemaChanges(empty, rows).public!
  const shapes = Object.values(schema.properties as Record<string, {value: unknown}>).map((entry) => entry.value)
  expect(shapes).toEqual([
    {type: url('string')},
    {type: url('string'), format: 'hm-url'},
    {type: url('account')},
    {type: url('string'), format: 'ipfs-url'},
    {type: url('date')},
    {type: url('date-time')},
    {type: url('integer')},
    {type: url('float')},
    {type: url('boolean')},
    {type: url('link')},
    {type: url('bytes')},
    {type: url('list'), items: {type: url('any')}},
    {type: url('struct'), properties: {}},
    {type: url('map'), values: {type: url('any')}},
    {type: url('any')},
    {anyOf: [{type: url('any')}]},
  ])
  expect(configRows({public: schema, private: null}).public.map((r) => r.kind)).toEqual([...CONFIG_KINDS])
})

test('duplicate and invalid name errors stay with rows and prevent encode; names are case-sensitive', () => {
  const rows = configRows({public: struct({A: text, _x2: text}), private: struct({B: text})})
  for (const name of ['', '1abc', ' abc', 'a-b', 'a b']) {
    rows.public[0]!.name = name
    expect(validateConfigRows(rows).public[0]!.error).not.toBe('')
    expect(() => configSchemaChanges(empty, rows)).toThrow()
  }
  for (const name of ['B', '_x2']) {
    rows.public[0]!.name = name
    const both = validateConfigRows(rows)
    expect([...both.public, ...both.private].filter((r) => r.error).length).toBe(2)
  }
  rows.public[0]!.name = 'b'
  expect(validateConfigRows(rows).public[0]!.error).toBe('')
})

test('legacy unwrapped schemas and unrelated required names survive editing', () => {
  const legacy = {
    ...struct({flag: {type: url('boolean'), extension: 1}, extra: {type: url('integer')}}),
    required: ['flag', 'inherited'],
  }
  const before = {public: legacy, private: null}
  const rows = configRows(before)
  expect(rows.public.map((r) => [r.kind, r.required])).toEqual([
    ['boolean', true],
    ['integer', false],
  ])
  rows.public[0]!.name = 'enabled'
  rows.public[1]!.required = true
  expect(configSchemaChanges(before, rows).public).toEqual({
    ...legacy,
    required: ['enabled', 'inherited', 'extra'],
    properties: {enabled: legacy.properties.flag, extra: legacy.properties.extra},
  })
})

test('app wins within each visibility, then first linked tool wins; removing app field reveals tool requirement without adding it to draft', () => {
  const app = configRows({public: struct({A: {...text, required: false}}), private: null})
  const tool1 = configRows({public: struct({A: text, B: text}), private: struct({A: text})})
  const tool2 = configRows({public: struct({B: {...text, required: false}, C: text}), private: null})
  const merged = effectiveConfigRows(app, [tool1, tool2])
  expect(merged.public.map((f) => [f.name, f.required])).toEqual([
    ['A', false],
    ['B', true],
    ['C', true],
  ])
  expect(merged.private.map((f) => f.name)).toEqual(['A'])
  expect(missingConfig(merged, {}, []).public).toEqual(['B', 'C'])
  expect(missingConfig(effectiveConfigRows(configRows(empty), [tool1, tool2]), {}, []).public).toEqual(['A', 'B', 'C'])
  expect(app.public.map((f) => f.name)).toEqual(['A'])
})

test('presence uses own public values (false and zero count); private missing stays unknown until key names are known', () => {
  const fields = Object.fromEntries(['f', 'n', 'blank', 'nil', 'constructor', '__proto__'].map((name) => [name, text]))
  const rows = configRows({public: struct(fields), private: struct({K: text, S: text, P: {...text, required: false}})})
  const values = {f: false, n: 0, blank: '', nil: null}
  expect(missingConfig(rows, values, null)).toEqual({
    public: ['blank', 'nil', 'constructor', '__proto__'],
    private: null,
  })
  expect(missingConfig(rows, values, []).private).toEqual(['K', 'S'])
  expect(missingConfig(rows, values, ['K']).private).toEqual(['S'])
  rows.public.at(-1)!.required = false
  expect(
    Object.keys(
      configSchemaChanges({public: struct(fields), private: null}, {...rows, private: []}).public!.properties as object,
    ),
  ).toContain('__proto__')
})
