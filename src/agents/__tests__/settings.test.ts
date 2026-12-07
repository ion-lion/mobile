import {afterEach, expect, test} from 'bun:test'
import {encode, decode} from '../../crypto/cbor'
import {sources, MOCK_AGENTS_URL as base} from '../sources'

const realFetch = globalThis.fetch
const at = 1_800_000_000_123.75
const id = 'hm://space/my-agent'
const visit = 4
const cbor = (x: unknown, status = 200) => new Response(encode(x) as BodyInit, {status})
afterEach(() => {
  globalThis.fetch = realFetch
})

function fixture() {
  const account: string = (sources.agentsUseTestKey as any)([], {}).id
  const scope = `${base}|${account}|${id}|${visit}`
  const actions: any[] = []
  const agent: any = {
    id,
    account: 'owner',
    accessRole: 'writer',
    definition: {
      name: 'Agent',
      modelProvider: 'Mine',
      model: 'gpt-6-astra',
      reasoningLevel: 'max',
      enabledModels: [{provider: 'Else', model: 'custom'}],
      signingKeys: ['work'],
      systemPrompt: [{text: 'Keep me'}],
      tools: ['read'],
      extension: {futureField: true},
    },
  }
  const state = {
    providers: [
      {name: 'Mine', type: 'openai'},
      {name: 'Else', type: 'custom'},
    ],
    models: [{id: 'gpt-6-astra'}, {id: 'gpt-5.2'}, {id: 'gpt-4o'}, {id: 'text-embedding'}],
    intercept: undefined as undefined | ((action: any) => Response | Promise<Response> | undefined),
  }
  globalThis.fetch = (async (url, init: any) => {
    expect(String(url)).toBe(base + '/api/message')
    const {type, protocol, action} = decode<any>(init.body)
    expect(type).toBe('AgentsAction')
    expect(protocol).toBe(3)
    expect(action.ts).toBe(Math.floor(at))
    actions.push(action)
    const response = state.intercept?.(action)
    if (response) return response
    switch (action._) {
      case 'ListModelProviders':
        return cbor({_: 'ListModelProvidersResponse', providers: state.providers})
      case 'ListProviderModels':
        return cbor({_: 'ListProviderModelsResponse', models: state.models})
      case 'UpdateAgent':
        agent.definition = action.definition
      case 'GetAgent':
        return cbor({_: 'GetAgentResponse', agent})
    }
    throw new Error('Unexpected action')
  }) as typeof fetch
  return {
    account,
    scope,
    actions,
    agent,
    state,
    load: () => (sources.agentsLoadSettings as any)([id, account, base, visit, at], {}),
    models: (provider = 'Mine', refresh = 0) =>
      (sources.agentsSettingsModels as any)([provider, account, base, id, visit, refresh, at], {}),
    save: (provider: string, model: string, level: string, effort: string, v = visit) =>
      (sources.agentsSaveSettings as any)([id, account, base, v, provider, model, level, effort, at], {}),
  }
}

test('load uses the shared agent owner’s catalog; display model capabilities from type, not provider name', async () => {
  const f = fixture()
  const result = await f.load()
  expect(result).toMatchObject({
    owner: f.scope,
    server: '127.0.0.1:3068',
    canWrite: true,
    provider: 'Mine',
    model: 'gpt-6-astra',
    reasoning: 'max',
    thoroughness: 'normal',
    error: '',
  })
  expect(result.providers[0]).toEqual({id: 'Mine', label: 'Mine', logo: 'openai'})
  expect(result.levels.map((l: any) => l.label)).toEqual(['Default', 'Low', 'Medium', 'High', 'X-High', 'Max'])
  expect(result.levels.every((l: any) => l.help.length > 0)).toBe(true)
  expect(f.actions.every((a) => a.agentId === id)).toBe(true)
  f.state.providers = []
  expect(await f.load()).toMatchObject({provider: 'Mine', model: 'gpt-6-astra', providers: [], levels: [], error: ''})
})

test('models use provider, visit and refresh scope, distinguish empty/error, and never write', async () => {
  const f = fixture()
  await f.load()
  const result = await f.models('Mine', 1)
  expect(result.owner).toBe(`${f.scope}|Mine|1`)
  expect(result.models.map((m: any) => m.id)).toEqual(['gpt-6-astra', 'gpt-5.2', 'gpt-4o'])
  expect(result.models[1].levels[0]).toMatchObject({id: '', label: 'Reasoning off'})
  expect(result.models[2].levels).toEqual([])
  expect(f.actions.slice(2)).toEqual([
    {_: 'ListProviderModels', agentId: id, provider: 'Mine', refresh: true, ts: Math.floor(at)},
  ])
  f.state.models = []
  expect(await f.models('Else')).toEqual({owner: `${f.scope}|Else|0`, models: [], error: ''})
  f.state.intercept = () => cbor({_: 'Unrecognized'})
  expect((await f.models('Mine', 2)).error).not.toBe('')
})

test('updates preserve opaque fields from a fresh definition and coerce reasoning atomically', async () => {
  const f = fixture()
  await f.load()
  f.agent.definition.systemPrompt = [{text: 'Edited elsewhere'}]
  const prior = structuredClone(f.agent.definition)
  const cleared = await f.save('Mine', 'gpt-5', 'max', 'normal')
  expect(cleared).toMatchObject({reasoning: '', model: 'gpt-5', error: ''})
  const {reasoningLevel, ...untouched} = prior
  expect(f.agent.definition).toEqual({...untouched, model: 'gpt-5'})
  expect((await f.save('Mine', 'gpt-5.2', 'high', 'deep')).reasoning).toBe('high')
  expect(f.agent.definition.thoroughness).toBe('deep')
  expect(await f.save('Else', 'other', 'high', 'quick')).toMatchObject({
    provider: 'Else',
    model: 'other',
    levels: [],
    reasoning: '',
    thoroughness: 'quick',
    error: '',
  })
  expect(await f.load()).toMatchObject({provider: 'Else', model: 'other', thoroughness: 'quick'})
})

test('readers, chatters and unknown shared roles cannot send a write', async () => {
  const f = fixture()
  for (const role of ['reader', 'chatter', 'unknown', undefined]) {
    if (role === undefined) delete f.agent.accessRole
    else f.agent.accessRole = role
    expect((await f.save('Mine', 'gpt-5', '', 'deep')).canWrite).toBe(false)
  }
  expect(f.actions.some((a) => a._ === 'UpdateAgent')).toBe(false)
  f.agent.account = f.account
  expect((await f.load()).canWrite).toBe(true)
})

test('typed rejection restores confirmed model and reasoning, without displaying server text', async () => {
  const f = fixture()
  f.state.intercept = (a) =>
    a._ === 'UpdateAgent' ? cbor({_: 'Error', message: 'unsafe private details'}, 403) : undefined
  const r = await f.save('Else', 'other', '', 'quick')
  expect(r).toMatchObject({
    owner: f.scope,
    provider: 'Mine',
    model: 'gpt-6-astra',
    reasoning: 'max',
    thoroughness: 'normal',
  })
  expect(r.error).toContain('Permission')
  expect(r.error).not.toContain('private')
})

test('lost or malformed acknowledgements trigger a read, never replay or claim success', async () => {
  for (const landed of [true, false]) {
    const f = fixture()
    f.state.intercept = (a) => {
      if (a._ !== 'UpdateAgent') return
      if (landed) {
        f.agent.definition = a.definition
        throw new TypeError('network reset')
      }
      return cbor({_: 'GetAgentResponse', agent: {...f.agent, id: 'another agent'}})
    }
    const r = await f.save('Else', 'other', '', 'quick')
    expect(r.model).toBe(landed ? 'other' : 'gpt-6-astra')
    expect(r.error).toContain('not confirmed')
    expect(f.actions.filter((a) => a._ === 'GetAgent')).toHaveLength(2)
    expect(f.actions.filter((a) => a._ === 'UpdateAgent')).toHaveLength(1)
  }
})

test('failed recovery returns unknown settings, not stale confirmed or draft values', async () => {
  const f = fixture()
  let lost = false
  f.state.intercept = (a) => {
    if (a._ === 'UpdateAgent') lost = true
    if (lost) throw new TypeError('offline')
  }
  const r = await f.save('Else', 'other', '', 'quick')
  expect(r.model).toBe('')
  expect(r.canWrite).toBe(false)
  expect(r.error).toContain('Reload')
})

test('reopening an agent while a save is pending does not interleave its writes', async () => {
  const f = fixture()
  let ack!: () => void, started!: () => void
  const waiting = new Promise<void>((r) => (started = r))
  f.state.intercept = (a) => {
    if (a._ === 'UpdateAgent' && a.definition.model === 'first')
      return new Promise((resolve) => {
        ack = () => {
          f.agent.definition = {...a.definition, revisionMarker: 'from first write'}
          resolve(cbor({_: 'GetAgentResponse', agent: f.agent}))
        }
        started()
      })
  }
  const one = f.save('Else', 'first', '', 'normal')
  await waiting
  const two = f.save('Else', 'second', '', 'quick', visit + 1)
  expect(f.actions.filter((a) => a._ === 'GetAgent')).toHaveLength(1)
  ack()
  const replies = await Promise.all([one, two])
  expect(replies.map((r) => r.model)).toEqual(['first', 'second'])
  expect(f.agent.definition.revisionMarker).toBe('from first write')
  expect(replies[1].owner).not.toBe(replies[0].owner)
})

test('session reads and live changes expose only explicit model overrides, empty when inheriting', async () => {
  const f = fixture()
  const session = {id: 's', agentId: id, status: 'idle', modelOverride: {provider: 'Else', model: 'on-session'}}
  f.state.intercept = (a) => (a._ === 'GetSession' ? cbor({_: 'GetSessionResponse', session, events: []}) : undefined)
  const thread = await (sources.agentsSession as any)([base, f.account, 's', true, at], {})
  expect(thread.modelOverride).toBe('on-session')
  let map!: (event: any, socket: any) => any
  globalThis.fetch = (async (_url, init: any) => {
    map = init.exactStream
    return {}
  }) as any
  ;(sources.agentsSessionStream as any)([base, f.account, 's', true, at, thread], {})
  const update = (modelOverride?: typeof session.modelOverride) =>
    map({type: 'message', data: JSON.stringify({_: 'change', value: {...session, modelOverride}})}, {})
  expect(update({provider: 'Mine', model: 'new-pin'}).modelOverride).toBe('new-pin')
  expect(update().modelOverride).toBe('')
})
