import {afterEach, expect, spyOn, test} from 'bun:test'
import {loadToolForm, validateToolInput} from '../tool-form'

const server = 'https://gateway.example/'
const uid = 'z6MkfzKMhF9k1oPaQsShWAg8xJzbWf5kaZgn1MkeZvhcAsmB'
const cid = 'bafyreih2wire7gxfpoqwxfelop6lkd7b6c5n2t6w4a23tfpzpmgs3vnzym'
const childCid = 'bafyreidd4lkitguxkfnnyoxlxib5qkr6cmfwy254vzsmmjho46gtr242vu'
const ref = `ipfs://${cid}`
const kind = (name: string, rest = {}) => ({type: `hm://hyper.media/${name}`, ...rest})
const struct = (properties: object) => kind('struct', {properties})
const field = (value: unknown, rest = {}) => ({value, ...rest})
let fetchSpy: ReturnType<typeof spyOn>
afterEach(() => fetchSpy?.mockRestore())

function serve(value: unknown) {
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({json: {value}}))
  return fetchSpy
}

test('empty refs and the built-in empty struct do not fetch; a blank nonempty ref does not pass', async () => {
  serve(null)
  expect(await loadToolForm('', '')).toEqual([])
  expect(await loadToolForm('', 'hm://hyper.media/page-input')).toEqual([])
  expect(validateToolInput([], [])).toEqual({input: {}, errors: [], missing: false})
  await expect(loadToolForm(server, ' ')).rejects.toThrow()
  expect(fetchSpy).not.toHaveBeenCalled()
})

test('required means edit presence; defaults are display-only, and false, zero and empty strings survive', async () => {
  serve(
    struct({
      flag: field(kind('boolean'), {required: true, default: false, description: 'Enabled?'}),
      count: field(kind('integer', {minimum: 0, maximum: 4}), {required: true, default: 0}),
      title: field(kind('string'), {required: true}),
      optional: field(kind('string'), {default: 'omit me'}),
    }),
  )
  const fields = await loadToolForm(server, ref)
  expect(fields).toEqual([
    {name: 'flag', required: true, description: 'Enabled?', kind: 'boolean', choices: [], initial: 'false'},
    {name: 'count', required: true, description: '', kind: 'integer', choices: [], initial: '0'},
    {name: 'title', required: true, description: '', kind: 'string', choices: [], initial: ''},
    {name: 'optional', required: false, description: '', kind: 'string', choices: [], initial: 'omit me'},
  ])
  expect(validateToolInput(fields, []).missing).toBe(true)
  expect(
    validateToolInput(fields, [
      {name: 'flag', value: 'false'},
      {name: 'count', value: '0'},
      {name: 'title', value: ''},
    ]),
  ).toEqual({input: {flag: false, count: 0, title: ''}, errors: [], missing: false})
  for (const value of [' ', '1.1', '5', '0x2', 'Infinity', '-1']) {
    const invalid = validateToolInput(fields, [{name: 'count', value}])
    expect(invalid.errors.some(error => error.startsWith('count:'))).toBe(true)
    expect(invalid.input).not.toHaveProperty('count')
  }
  expect(
    validateToolInput(
      fields.map(item => ({...item})),
      [],
    ).errors.length,
  ).toBeGreaterThan(0)
})

test('literal unions use unique display strings and return the selected typed scalar', async () => {
  serve(
    struct({
      mode: field({anyOf: ['draft', 'live']}, {default: 'draft'}),
      mixed: field({anyOf: ['0', {value: 0, description: 'a number'}, false, null, '', 0]}, {default: false}),
    }),
  )
  const fields = await loadToolForm(server, cid)
  expect(fields[0]?.choices).toEqual(['draft', 'live'])
  expect(fields[1]?.choices).toEqual(['"0"', '0', 'false', 'null', '""'])
  expect(fields[1]?.initial).toBe('false')
  for (const [value, expected] of [
    ['"0"', '0'],
    ['0', 0],
    ['false', false],
    ['null', null],
    ['""', ''],
  ] as const) {
    expect(validateToolInput(fields, [{name: 'mixed', value}])).toEqual({
      input: {mixed: expected},
      errors: [],
      missing: false,
    })
  }
  const invalid = validateToolInput(fields, [{name: 'mode', value: 'review'}])
  expect(invalid.missing).toBe(false)
  expect(invalid.errors).toEqual(['mode: choose an allowed value'])
})

test('nested structs, maps and lists are validated rather than accepted as opaque text', async () => {
  const item = struct({id: field(kind('string', {minLength: 1, maxLength: 1}), {required: true})})
  serve(
    struct({
      config: field(
        struct({
          ids: field(kind('list', {items: item, minItems: 1, maxItems: 2}), {required: true}),
          weights: field(kind('map', {values: kind('float')})),
        }),
      ),
    }),
  )
  const fields = await loadToolForm(server, ref)
  expect(fields[0]?.kind).toBe('json')
  const input = {config: {ids: [{id: '🐈'}], weights: {first: 0, second: 1.25}}}
  expect(validateToolInput(fields, [{name: 'config', value: JSON.stringify(input.config)}])).toEqual({
    input,
    errors: [],
    missing: false,
  })
  for (const [value, error] of [
    ['{', 'valid JSON'],
    ['{}', 'config.ids: required'],
    ['{"ids":[]}', 'config.ids: list length'],
    ['{"ids":[{}]}', 'config.ids[0].id: required'],
    ['{"ids":[{"id":"aa"}]}', 'config.ids[0].id: string length'],
    ['{"ids":[{"id":"a","extra":1}]}', 'config.ids[0].extra: unexpected property'],
    ['{"ids":[{"id":"a"}],"weights":{"bad":"1"}}', 'config.weights.bad: expected a finite number'],
    ['{"__proto__":{"polluted":true}}', 'unsupported JSON value'],
  ]) {
    expect(validateToolInput(fields, [{name: 'config', value: value!}]).errors[0]).toContain(error!)
  }
  expect(validateToolInput(fields, [{name: 'typo', value: 'x'}]).errors).toEqual(['typo: unknown field'])
  expect(
    validateToolInput(fields, [
      {name: 'config', value: '{}'},
      {name: 'config', value: '{}'},
    ]).errors,
  ).toContain('config: duplicate edit')
})

test('follows Resource schemaDefinition and deduplicates nested GetCID reads only at the provided gateway', async () => {
  const opts: RequestInit[] = []
  const urls: string[] = []
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (request, init) => {
    const url = new URL(String(request))
    urls.push(url.href)
    opts.push(init!)
    if (url.pathname.endsWith('/Resource'))
      return Response.json({json: {type: 'document', document: {metadata: {schemaDefinition: ref}}}})
    if (url.searchParams.get('cid') === cid)
      return Response.json({
        value: {
          ...struct({
            a: field(kind('date')),
            b: field({type: `ipfs://${childCid}`}),
            c: field({ref: `ipfs://${childCid}`}),
          }),
          schema: {'/': childCid},
        },
      })
    return Response.json({value: kind('string', {pattern: '^[a-z]+$'})})
  })
  const fields = await loadToolForm(server, `https://reference-only.example/hm/${uid}/input`)
  expect(urls).toEqual([
    `${server}api/Resource?id=${encodeURIComponent(`hm://${uid}/input`)}`,
    `${server}api/GetCID?cid=${cid}`,
    `${server}api/GetCID?cid=${childCid}`,
  ])
  expect(opts.every(opt => opt.credentials === 'omit' && opt.redirect === 'error')).toBe(true)
  expect(
    validateToolInput(fields, [
      {name: 'a', value: '2030-99-03'},
      {name: 'b', value: 'ABC'},
    ]).errors,
  ).toHaveLength(2)
  expect(
    validateToolInput(fields, [
      {name: 'a', value: '2030-01-03'},
      {name: 'b', value: 'abc'},
    ]).errors,
  ).toEqual([])
})

test('refuses unsafe destinations and malformed references before fetching', async () => {
  serve(null)
  for (const unsafe of [
    'http://gateway.example',
    'file:///etc',
    'https://alice:secret@gateway.example',
    'https://gateway.example?x=1',
  ]) {
    await expect(loadToolForm(unsafe, ref)).rejects.toThrow()
  }
  for (const bad of [
    'https://outside.example/input',
    `${ref}/path`,
    `${ref}?x=1`,
    `hm://${uid}/input?v=latest`,
    'ipfs://not-a-cid',
  ]) {
    await expect(loadToolForm(server, bad)).rejects.toThrow()
  }
  expect(fetchSpy).not.toHaveBeenCalled()
})

test('fails closed on HTTP errors, invalid schemas, unresolved and cyclic includes', async () => {
  serve(null)
  fetchSpy.mockImplementation(async () => new Response('', {status: 404}))
  await expect(loadToolForm(server, ref)).rejects.toThrow(/404/)
  for (const malformed of [
    null,
    {type: 'object', properties: {}},
    kind('string'),
    kind('struct', {properties: {}, values: {}}),
    struct({bad: {type: 'string'}}),
    struct({bad: field(kind('boolean'), {required: 'yes'})}),
    struct({bad: field(kind('integer'), {default: false})}),
    struct({bad: field(kind('integer', {minimum: '0'}))}),
    struct({bad: field(kind('bytes'))}),
    struct({bad: field(kind('string', {pattern: '^(a+)+$'}))}),
    struct({bad: field({anyOf: [{type: 'bogus'}, kind('string')]})}),
    struct({bad: field({type: `hm://${uid}/not-found`})}),
    struct({bad: field({type: ref})}),
  ]) {
    fetchSpy.mockImplementation(async () => Response.json({value: malformed}))
    await expect(loadToolForm(server, ref)).rejects.toThrow()
  }
})
