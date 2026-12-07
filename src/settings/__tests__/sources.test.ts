import {expect, spyOn, test} from 'bun:test'
import {CID} from 'multiformats/cid'
import {create} from 'multiformats/hashes/digest'
import type {Args, Result, Storage, Store} from '../../../app.contract.d.ts'
import type {ConfigField, Declarations} from '../declarations'
import {createSettingsSources, type SettingsDependencies} from '../sources'

const now = 1_800_000_000_321
const server = 'https://seed.example'
const account = 'owner'
const hostId = 'hm://owner/weather'
const destination = 'https://run.example/hm/api/apps'
const sentinel = 'dummy-private-never-in-a-source-result'
const cid = (n: number) => CID.createV1(0x71, create(0x12, new Uint8Array(32).fill(n))).toString()
const field = (name: string, type: ConfigField['type'] = 'string'): ConfigField => ({
  name,
  type,
  description: '',
  provenance: 'For weather',
  required: true,
})
const setting = (name: string, text: string) => ({name, text})
const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return {promise, resolve, reject}
}

type PrivateWrite = Parameters<SettingsDependencies['updatePrivate']>[0]
type PublicWrite = Parameters<SettingsDependencies['publishPublic']>[0]
type StatusRead = Parameters<SettingsDependencies['getPrivateKeys']>[0]

function rig(hosting?: SettingsDependencies["hosting"]) {
  const doc: Declarations = {
    kind: 'app',
    document: {
      account,
      path: '/weather',
      genesis: cid(1),
      generationInfo: {generation: 1},
      version: cid(2),
      metadata: {
        type: 'hm://hyper.media/app',
        appEnvironmentUrl: destination,
        publicConfig: {a: 'original', b: 'other', enabled: false, count: 0, undeclared: 'not in the form'},
      },
    },
    publicFields: [field('a'), field('b'), field('enabled', 'boolean'), field('count', 'integer')],
    privateFields: [field('apiKey'), field('alreadySet')],
    publicError: '',
    privateError: '',
  }
  const model = {
    doc,
    owner: true,
    keys: ['alreadySet'],
    read: undefined as undefined | (() => Promise<Declarations>),
    status: undefined as undefined | ((input: StatusRead) => Promise<string[]>),
    update: undefined as undefined | ((input: PrivateWrite) => Promise<string[]>),
    publish: undefined as undefined | ((input: PublicWrite) => Promise<void>),
  }
  const calls: string[] = []
  const persisted: unknown[][] = []
  const store = {
    get: () => null,
    set: (...args: unknown[]) => {
      persisted.push(args)
    },
    forget: (...args: unknown[]) => {
      persisted.push(args)
    },
  } as Store
  const storage = new Proxy({} as Storage, {
    get: (_target, key) => {
      persisted.push([key])
      throw new Error('Settings must not use file persistence')
    },
  })
  const sources = createSettingsSources({
    hosting,
    async loadDeclarations(origin, id) {
      calls.push(`declarations:${origin}:${id}`)
      return model.read ? model.read() : structuredClone(model.doc)
    },
    hasOwnerKey(s, id) {
      return s === store && id === account && model.owner
    },
    runtimeDestination(_kind, d) {
      return (d as Declarations['document']).metadata.appEnvironmentUrl ?? ''
    },
    async getPrivateKeys(input) {
      expect(input.store).toBe(store)
      expect(input.isCurrent?.()).toBe(true)
      calls.push(`read-private:${input.destination}`)
      return model.status ? model.status(input) : [...model.keys]
    },
    async updatePrivate(input) {
      expect(input.store).toBe(store)
      expect(input.isCurrent()).toBe(true)
      calls.push(`write-private:${input.destination}`)
      if (model.update) return model.update(input)
      model.keys = [...new Set([...model.keys, ...Object.keys(input.patch)])]
      return [...model.keys]
    },
    async publishPublic(input) {
      expect(input.store).toBe(store)
      expect(input.isCurrent()).toBe(true)
      calls.push(`write-public:${input.server}`)
      if (model.publish) return model.publish(input)
      Object.assign(model.doc.document.metadata.publicConfig, input.patch)
    },
  })
  const args: Args<'settingsLoad'> = ['visit', server, hostId, account, 1, now, server]
  const load = (
    overrides: Partial<{visit: string; server: string; hostId: string; account: string; epoch: number; configured: string}> = {},
  ) =>
    sources.settingsLoad(
      [
        overrides.visit ?? args[0],
        overrides.server ?? args[1],
        overrides.hostId ?? args[2],
        overrides.account ?? args[3],
        overrides.epoch ?? args[4],
        args[5],
        overrides.configured ?? args[6],
      ],
      store,
      storage,
    )
  const save = (
    {visit, token}: Pick<Result<'settingsLoad'>, 'visit' | 'token'>,
    section: string,
    edits: Args<'settingsSave'>[3],
  ) => sources.settingsSave([visit, token, section, edits, now + 1], store, storage)
  const host = (page: Result<"settingsLoad">, verb: string, target: string, edits: Args<"settingsHosting">[4] = []) =>
    sources.settingsHosting([page.visit, page.token, verb, target, edits, now + 1], store, storage)
  return {doc, calls, load, save, host, model, persisted}
}

const sendPrivate = (r: ReturnType<typeof rig>, p: Result<'settingsLoad'>) =>
  r.save(p, 'private', [setting('apiKey', sentinel)])

test('projects only declared public fields and verified private presence; no value goes back', async () => {
  const r = rig()
  r.doc.document.metadata.privateConfig = {apiKey: sentinel}
  r.model.keys.push(sentinel) // even keys returned by a runtime aren't projected unless declared
  const p = await r.load()
  expect(p).toMatchObject({
    visit: 'visit',
    hostId,
    account,
    server,
    kind: 'app',
    destination,
    canEdit: true,
    canSecret: true,
  })
  expect(p.token).not.toBe('')
  expect(p.publicFields.map(({name, value, missing, isSet}) => [name, value, missing, isSet])).toEqual([
    ['a', 'original', false, false],
    ['b', 'other', false, false],
    ['enabled', 'false', false, false],
    ['count', '0', false, false],
  ])
  expect(p.privateFields.map(({name, value, missing, isSet}) => [name, value, missing, isSet])).toEqual([
    ['apiKey', '', true, false],
    ['alreadySet', '', false, true],
  ])
  expect(JSON.stringify(p)).not.toContain(sentinel)
  expect(JSON.stringify(p)).not.toContain('undeclared')
  expect(r.calls).toEqual([`declarations:${server}:${hostId}`, `read-private:${destination}`])
})

test('read-only viewers, missing local key, and no destination never probe or update private config', async () => {
  const r = rig()
  const viewer = await r.load({account: 'viewer'})
  expect(viewer).toMatchObject({canEdit: false, canSecret: false, statusError: ''})
  expect(viewer.privateFields.every((f) => !f.missing && !f.isSet && f.value === '')).toBe(true)
  r.model.owner = false
  const noKey = await r.load({epoch: 2})
  expect(noKey).toMatchObject({canEdit: false, canSecret: false})
  expect(await r.save(noKey, 'public', [setting('a', 'x')])).toMatchObject({ok: false, stale: false})
  r.model.owner = true
  delete r.doc.document.metadata.appEnvironmentUrl
  const noServer = await r.load({epoch: 3})
  expect(noServer).toMatchObject({canEdit: true, canSecret: false, destination: '', statusError: ''})
  expect(await sendPrivate(r, noServer)).toMatchObject({ok: false, stale: false})
  expect(r.calls.every((c) => c.startsWith('declarations:'))).toBe(true)
})

test('public writes rebase on fresh heads, patch edited keys only, and leave a private draft valid', async () => {
  const r = rig()
  const p = await r.load()
  r.doc.document.version = cid(3)
  r.doc.document.metadata.publicConfig.b = 'concurrent but unedited'
  const refreshed = await r.load({epoch: 2})
  expect(refreshed.token).toBe(p.token)
  expect(refreshed.publicFields.find((f) => f.name === 'b')?.value).toBe('concurrent but unedited')
  r.model.publish = async (input) => {
    expect(input.document).toMatchObject({version: cid(3), metadata: {publicConfig: {b: 'concurrent but unedited'}}})
    expect(input.patch).toEqual({a: null, enabled: true, count: 2})
    expect(input.now).toBe(now + 1)
    Object.assign(r.doc.document.metadata.publicConfig, input.patch)
  }
  expect(await r.save(p, 'public', [setting('a', ''), setting('enabled', 'true'), setting('count', '2')])).toEqual({
    visit: p.visit,
    token: p.token,
    section: 'public',
    ok: true,
    reload: true,
    stale: false,
    error: '',
  })
  r.doc.document.version = cid(4)
  const after = await r.load({epoch: 3})
  expect(after.token).toBe(p.token)
  expect(after.publicFields[0]).toMatchObject({missing: true, value: ''})
  expect(await sendPrivate(r, p)).toMatchObject({ok: true, section: 'private'})
  expect(r.calls.filter((c) => c.startsWith('write'))).toEqual([
    `write-public:${server}`,
    `write-private:${destination}`,
  ])
  r.model.publish = undefined
  expect(await r.save(after, 'public', [setting('count', '3')])).toMatchObject({ok: true})
})

test('public conflict compares edited keys to the token baseline even across a check-again', async () => {
  const r = rig()
  const original = await r.load()
  r.doc.document.version = cid(3)
  r.doc.document.metadata.publicConfig.a = 'a different writer’s value'
  expect((await r.load({epoch: 2})).token).toBe(original.token)
  expect(await r.save(original, 'public', [setting('a', 'draft')])).toMatchObject({
    ok: false,
    stale: true,
    reload: true,
  })
  expect(await sendPrivate(r, original)).toMatchObject({ok: false, stale: true})
  expect(r.calls.some((c) => c.startsWith('write'))).toBe(false)
  const rebased = await r.load({epoch: 3})
  expect(rebased.token).not.toBe(original.token)
  expect(await r.save(rebased, 'public', [setting('a', 'new draft')])).toMatchObject({ok: true})
})

const drift: Array<[string, (r: ReturnType<typeof rig>) => void]> = [
  [
    'authority',
    (r) => {
      r.model.owner = false
    },
  ],
  [
    'destination',
    (r) => {
      r.doc.document.metadata.appEnvironmentUrl = 'https://another.example'
    },
  ],
  [
    'genesis',
    (r) => {
      r.doc.document.genesis = cid(10)
    },
  ],
  [
    'generation',
    (r) => {
      r.doc.document.generationInfo.generation = 2
    },
  ],
  [
    'unverified generation',
    (r) => {
      delete r.doc.document.generationInfo
    },
  ],
  [
    'kind',
    (r) => {
      r.doc.kind = 'agent'
      r.doc.document.metadata.type = 'hm://hyper.media/agent'
    },
  ],
  [
    'private field name',
    (r) => {
      r.doc.privateFields[0]!.name = 'different'
    },
  ],
  [
    'private field provenance',
    (r) => {
      r.doc.privateFields[0]!.provenance = 'For a different tool'
    },
  ],
  [
    'private field description',
    (r) => {
      r.doc.privateFields[0]!.description = 'Different purpose'
    },
  ],
  [
    'private field requiredness',
    (r) => {
      r.doc.privateFields[0]!.required = false
    },
  ],
  [
    'private field type',
    (r) => {
      r.doc.privateFields[0]!.type = 'integer'
    },
  ],
  [
    'private field format',
    (r) => {
      r.doc.privateFields[0]!.format = 'date'
    },
  ],
  [
    'public declaration',
    (r) => {
      r.doc.publicFields.push(field('added'))
    },
  ],
  [
    'unverified private declaration',
    (r) => {
      r.doc.privateError = sentinel
    },
  ],
]
for (const [name, change] of drift) {
  test(`a fresh preflight rejects a prior token on change of ${name}`, async () => {
    const r = rig()
    const p = await r.load()
    change(r)
    const reply = name.startsWith('private')
      ? await r.save(p, 'public', [setting('a', 'draft')])
      : await sendPrivate(r, p)
    expect(reply).toMatchObject({stale: true, reload: true, ok: false})
    expect(r.calls.filter((c) => c.startsWith('declarations'))).toHaveLength(2)
    expect(r.calls.some((c) => c.startsWith('write'))).toBe(false)
    const newer = await r.load({epoch: 2})
    expect(newer.token).not.toBe(p.token)
    expect(JSON.stringify([reply, newer])).not.toContain(sentinel)
  })
}

for (const [name, args] of Object.entries({
  visit: {visit: 'next'},
  server: {server: 'https://other.example'},
  host: {hostId: 'hm://owner/other'},
  identity: {account: 'other'},
})) {
  test(`a new ${name} does not reuse a token`, async () => {
    const r = rig()
    const p = await r.load()
    const next = await r.load(args)
    expect(next.token).not.toBe(p.token)
    expect(await sendPrivate(r, p)).toMatchObject({ok: false, stale: true})
    expect(r.calls.some((c) => c.startsWith('write'))).toBe(false)
    expect((await r.load()).token).not.toBe(p.token)
  })
}

test('initial unknown status is neither missing nor editable; later verification enables editing', async () => {
  const r = rig()
  r.model.status = async () => {
    throw new Error(sentinel)
  }
  const unknown = await r.load()
  expect(unknown).toMatchObject({
    canEdit: true,
    canSecret: false,
    statusError: 'Could not verify the private settings on this server.',
  })
  expect(unknown.privateFields.every((f) => !f.missing && !f.isSet)).toBe(true)
  expect(JSON.stringify(unknown)).not.toContain(sentinel)
  expect(await sendPrivate(r, unknown)).toMatchObject({ok: false, stale: false})
  expect(r.calls.some((c) => c.startsWith('write-private'))).toBe(false)
  r.model.status = undefined
  const verified = await r.load({epoch: 2})
  expect(verified).toMatchObject({token: unknown.token, canSecret: true, statusError: ''})
  expect(verified.privateFields[0]).toMatchObject({missing: true, isSet: false})
})

test('uncertain write refreshes status independently of the retryable private draft, without leaking it', async () => {
  const r = rig()
  const log = spyOn(console, 'log').mockImplementation(() => {})
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  const error = spyOn(console, 'error').mockImplementation(() => {})
  try {
    const p = await r.load()
    r.model.update = async (input) => {
      // The request was applied but the response was unconfirmed. No value is stored by this fake.
      expect(input.patch).toEqual({apiKey: sentinel})
      expect(input.now).toBe(now + 1)
      r.model.keys.push('apiKey')
      throw new Error(sentinel)
    }
    const failed = await sendPrivate(r, p)
    expect(failed).toMatchObject({ok: false, stale: false, reload: true, token: p.token})
    r.model.status = async () => {
      throw {secret: sentinel}
    }
    const unknown = await r.load({epoch: 2})
    expect(unknown).toMatchObject({
      token: p.token,
      canSecret: true,
      statusError: 'Could not verify the private settings on this server.',
    })
    expect(unknown.privateFields.every((f) => !f.missing && !f.isSet)).toBe(true)
    r.model.status = undefined
    const rechecked = await r.load({epoch: 3})
    expect(rechecked).toMatchObject({token: p.token, statusError: ''})
    expect(rechecked.privateFields[0]).toMatchObject({missing: false, isSet: true, value: ''})
    r.model.update = async (input) => {
      expect(input.patch).toEqual({apiKey: sentinel})
      return [sentinel] // even a transport return must never be forwarded on success
    }
    const success = await sendPrivate(r, p)
    expect(success).toMatchObject({ok: true, reload: true, token: p.token})
    expect(JSON.stringify([p, failed, unknown, rechecked, success])).not.toContain(sentinel)
    expect(r.persisted).toEqual([])
    expect(log).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
  } finally {
    log.mockRestore()
    warn.mockRestore()
    error.mockRestore()
  }
})

test('validates the edit list before I/O; blanks are omitted from a private patch', async () => {
  const r = rig()
  const p = await r.load()
  const total = r.calls.length
  for (const [section, edits] of [
    ['public', [setting('count', '2.0')]],
    ['public', [setting('enabled', 'FALSE')]],
    ['private', [setting('apiKey', sentinel), setting('apiKey', sentinel)]],
    ['private', [setting('a', sentinel)]],
    ['private', [setting('apiKey', '')]],
    ['private', [setting('apiKey', 'a'.repeat(64 * 1024))]],
    [sentinel, [setting('apiKey', sentinel)]],
  ] as const) {
    const refused = await r.save(p, section, [...edits])
    expect(refused).toMatchObject({ok: false, reload: false, stale: false})
    expect(JSON.stringify(refused)).not.toContain(sentinel)
  }
  expect(r.calls).toHaveLength(total)
  r.model.update = async ({patch}) => {
    expect(Object.keys(patch)).toEqual(['apiKey'])
    expect(patch.apiKey).toBe(sentinel)
    return ['apiKey', 'alreadySet']
  }
  expect(await r.save(p, 'private', [setting('alreadySet', ''), setting('apiKey', sentinel)])).toMatchObject({ok: true})
})

test('failed load drops the prior token; retry cannot restore it, even on the same scope', async () => {
  const r = rig()
  const p = await r.load()
  r.model.read = async () => {
    throw new Error(sentinel)
  }
  const failed = await r.load({epoch: 2})
  expect(failed).toMatchObject({
    visit: p.visit,
    token: '',
    canEdit: false,
    canSecret: false,
    error: 'Could not verify the published settings host.',
  })
  expect(JSON.stringify(failed)).not.toContain(sentinel)
  const total = r.calls.length
  expect(await sendPrivate(r, p)).toMatchObject({ok: false, stale: true})
  expect(r.calls).toHaveLength(total)
  r.model.read = undefined
  const newer = await r.load({epoch: 3})
  expect(newer.token).not.toBe(p.token)
  expect(await sendPrivate(r, newer)).toMatchObject({ok: true})
  r.doc.publicError = r.doc.privateError = sentinel
  expect(await r.load({epoch: 4})).toMatchObject({
    token: '',
    canEdit: false,
    canSecret: false,
    publicFields: [],
    privateFields: [],
  })
  expect(await sendPrivate(r, newer)).toMatchObject({ok: false, stale: true})
})

test('a transient declaration preflight failure does not send, leak, or discard an otherwise bound draft', async () => {
  const r = rig()
  const p = await r.load()
  r.model.read = async () => {
    throw new Error(sentinel)
  }
  const refusal = await sendPrivate(r, p)
  expect(refusal).toMatchObject({token: p.token, stale: false, ok: false, reload: false})
  expect(JSON.stringify(refusal)).not.toContain(sentinel)
  expect(r.calls.some((c) => c.startsWith('write'))).toBe(false)
  r.model.read = undefined
  expect(await sendPrivate(r, p)).toMatchObject({ok: true})
})

test('overlapping same-scope loads block saves and a stale completion cannot revive or revoke a token', async () => {
  const r = rig()
  const p = await r.load()
  const old = deferred<Declarations>()
  const next = deferred<Declarations>()
  r.model.read = () => old.promise
  const earlier = r.load({epoch: 2})
  r.model.read = () => next.promise
  const later = r.load({epoch: 3})
  expect(await sendPrivate(r, p)).toMatchObject({stale: true})
  next.resolve(r.doc)
  expect((await later).token).toBe(p.token)
  old.reject(new Error(sentinel))
  expect(await earlier).toMatchObject({token: '', canSecret: false})
  r.model.read = undefined
  expect(await sendPrivate(r, p)).toMatchObject({ok: true})
})

test('closing immediately makes a pending private status read obsolete', async () => {
  const r = rig()
  const live = deferred<StatusRead>()
  const pending = deferred<string[]>()
  r.model.status = (input) => {
    live.resolve(input)
    return pending.promise
  }
  const earlier = r.load()
  const reading = await live.promise
  expect(reading.isCurrent?.()).toBe(true)
  expect(await r.load({visit: ''})).toMatchObject({visit: '', token: '', canSecret: false})
  expect(reading.isCurrent?.()).toBe(false)
  pending.resolve(['apiKey'])
  expect(await earlier).toMatchObject({token: '', privateFields: []})
})

for (const section of ['public', 'private'] as const) {
  test(`${section} save is single-flight and an epoch started before transport commits fences it`, async () => {
    const r = rig()
    const p = await r.load()
    const entered = deferred<PublicWrite | PrivateWrite>()
    const release = deferred<void>()
    let sends = 0
    const pause = async (input: PublicWrite | PrivateWrite) => {
      entered.resolve(input)
      await release.promise
      if (input.isCurrent()) sends++
    }
    r.model.publish = pause
    r.model.update = async (input) => {
      await pause(input)
      return ['apiKey']
    }
    const edits = [section === 'private' ? setting('apiKey', sentinel) : setting('a', 'attempt')]
    const first = r.save(p, section, edits)
    const input = await entered.promise
    expect(await r.save(p, section, edits)).toMatchObject({ok: false, stale: false})
    expect(await r.save(p, section === 'private' ? 'public' : 'private', [])).toMatchObject({ok: false, stale: false})
    expect(input.isCurrent()).toBe(true)
    const refreshed = r.load({epoch: 2})
    expect(input.isCurrent()).toBe(false) // before even waiting for the refresh
    expect((await refreshed).token).toBe(p.token)
    release.resolve()
    expect(await first).toMatchObject({ok: false, stale: true})
    expect(sends).toBe(0)
    r.model.publish = r.model.update = undefined
    expect(await r.save(p, section, edits)).toMatchObject({ok: true})
  })
}

test('close during save preflight prevents any write and an old flight cannot disturb a reopened visit', async () => {
  const r = rig()
  const p = await r.load()
  const old = deferred<Declarations>()
  r.model.read = () => old.promise
  const save = sendPrivate(r, p)
  await r.load({visit: ''})
  r.model.read = undefined
  const reopened = await r.load()
  expect(reopened.token).not.toBe(p.token)
  old.resolve(r.doc)
  expect(await save).toMatchObject({stale: true, ok: false})
  expect(r.calls.some((c) => c.startsWith('write'))).toBe(false)
  expect(await sendPrivate(r, reopened)).toMatchObject({ok: true})
})

test('key loss during an in-flight status read cannot commit the previously authorized page', async () => {
  const r = rig()
  const p = await r.load()
  const entered = deferred<StatusRead>()
  const pending = deferred<string[]>()
  r.model.status = (input) => {
    entered.resolve(input)
    return pending.promise
  }
  const load = r.load({epoch: 2})
  await entered.promise
  r.model.owner = false
  pending.resolve(['apiKey'])
  expect(await load).toMatchObject({token: '', canEdit: false, canSecret: false})
  expect(await sendPrivate(r, p)).toMatchObject({ok: false, stale: true})
  const noKey = await r.load({epoch: 3})
  expect(noKey).toMatchObject({canEdit: false, canSecret: false})
  expect(noKey.token).not.toBe(p.token)
})

test('a section that cannot be decoded does not block an unchanged verified section', async () => {
  const r = rig()
  r.doc.privateError = 'These declarations cannot be edited on this device.'
  const p = await r.load()
  expect(p).toMatchObject({canEdit: true, canSecret: false, privateFields: [], privateError: r.doc.privateError})
  expect(await sendPrivate(r, p)).toMatchObject({ok: false, stale: false})
  expect(await r.save(p, 'public', [setting('a', 'new')])).toMatchObject({ok: true})
  expect(r.calls.filter((c) => /private/.test(c))).toEqual([])
})


test('an owner-shaped document from a link-selected gateway is read-only, even with the local owner key', async () => {
  const r = rig()
  const p = await r.load({configured: 'https://other.example'})
  expect(p.publicFields.length).toBeGreaterThan(0)
  expect(p.canEdit || p.canSecret).toBe(false)
  expect(await sendPrivate(r, p)).toMatchObject({ok: false})
  expect(r.calls.some(c => c.startsWith('read-private') || c.startsWith('write'))).toBe(false)
})

function hostingRig() {
  let running = false
  let keys: string[] = []
  const calls: string[] = []
  const r = rig({
    normalizeHostingServer: (url) => url === destination ? url : '',
    advertisedHostingServer: async () => '',
    checkHosting: async () => ({running, keys, allowed: true, reason: ''}),
    startHosting: async (input) => {
      expect(input.isCurrent()).toBe(true)
      calls.push('start')
      running = true
      keys = Object.keys(input.patch)
    },
    stopHosting: async () => {calls.push('stop'); running = false; keys = []},
    updateAppHosting: async (input) => {
      calls.push('private')
      expect(Object.keys(input.patch)).toEqual(['apiKey'])
    },
    publishHostingServer: async () => {calls.push('publish')},
  })
  return {...r, runtimeCalls: calls}
}

test('hosting gates on latest published requirements and confirms start, patch, and stop without echoes', async () => {
  const r = hostingRig()
  const edits = [setting('apiKey', sentinel), setting('alreadySet', 'dummy-second')]
  const page = await r.load()
  expect(page.hosting.state).toBe('stopped')
  delete r.doc.document.metadata.publicConfig!.a
  expect(await r.host(page, 'start', destination, edits)).toMatchObject({ok: false})
  r.doc.document.metadata.publicConfig!.a = 'restored'
  expect(await r.host(page, 'start', destination, edits.slice(0, 1))).toMatchObject({ok: false})
  expect(r.runtimeCalls).toEqual([])
  expect(await r.host(page, 'start', destination, edits)).toMatchObject({ok: true})
  const running = await r.load({epoch: 2})
  expect(running.hosting).toMatchObject({state: 'running', keys: ['apiKey', 'alreadySet']})
  expect(JSON.stringify(running)).not.toContain(sentinel)
  expect(await r.host(running, 'private', destination, [setting('apiKey', sentinel)])).toMatchObject({ok: true})
  expect(await r.host(running, 'stop', destination)).toMatchObject({ok: true})
  expect((await r.load({epoch: 3})).hosting).toMatchObject({state: 'stopped', keys: []})
  expect(r.runtimeCalls).toEqual(['start', 'private', 'stop'])
})

test('hosting fences duplicate taps and drops a write when the visit goes away during the fresh read', async () => {
  const r = hostingRig()
  const page = await r.load()
  const pending = deferred<Declarations>()
  r.model.read = () => pending.promise
  const entries = [setting('apiKey', sentinel), setting('alreadySet', 'dummy-second')]
  const flight = r.host(page, 'start', destination, entries)
  expect(await r.host(page, 'start', destination, entries)).toMatchObject({ok: false, error: 'A settings save is already in progress.'})
  await r.load({visit: '', epoch: 2})
  pending.resolve(r.doc)
  expect(await flight).toMatchObject({ok: false, stale: true})
  expect(r.runtimeCalls).toEqual([])
})
