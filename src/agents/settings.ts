import {AgentRequestRejection} from './envelope'
import type {Wire} from './model'
import {curateProviderModels, modelLabel} from './model-utils'
import {modelReasoningSupport, REASONING_LEVEL_DESCRIPTIONS, REASONING_LEVEL_LABELS} from './protocol/reasoning'

type Action =
  | {_: 'GetAgent' | 'ListModelProviders'; agentId: string}
  | {_: 'ListProviderModels'; agentId: string; provider: string; refresh: boolean}
  | {_: 'UpdateAgent'; agentId: string; definition: Wire}
type RPC = (
  store: any,
  server: string,
  account: string,
  action: Action,
  now: number,
  kind?: 'read' | 'command',
) => Promise<Wire>
type LoadArgs = [agentId: string, account: string, server: string, visit: number, now: number]
type ModelsArgs = [
  provider: string,
  account: string,
  server: string,
  agentId: string,
  visit: number,
  refresh: number,
  now: number,
]
type SaveArgs = [
  agentId: string,
  account: string,
  server: string,
  visit: number,
  provider: string,
  model: string,
  reasoning: string,
  thoroughness: string,
  now: number,
]
type Provider = {id: string; label: string; logo: string}

function levels(type: string, model: string) {
  const support = modelReasoningSupport(type, model)
  if (!support) return []
  const usesDefault = support.offBehavior === 'default'
  return [
    {
      id: '',
      label: usesDefault ? 'Default' : 'Reasoning off',
      help: usesDefault
        ? 'The provider decides how much this model reasons.'
        : 'The model answers directly without extra reasoning.',
    },
    ...support.levels.map((id) => ({id, label: REASONING_LEVEL_LABELS[id], help: REASONING_LEVEL_DESCRIPTIONS[id]})),
  ]
}

function agentFrom(reply: Wire, id: string): Wire {
  const a = reply.agent
  if (
    reply._ !== 'GetAgentResponse' ||
    a?.id !== id ||
    typeof a.definition?.model !== 'string' ||
    typeof a.definition.modelProvider !== 'string'
  )
    throw new Error('Invalid agent reply')
  return a
}

function settingsOwner(server: string, account: string, agentId: string, visit: number) {
  return `${server}|${account}|${agentId}|${visit}`
}
function empty(owner: string, base: string) {
  let server = ''
  try {
    server = new URL(base).host
  } catch {
    /* no server selected */
  }
  return {
    owner,
    server,
    canWrite: false,
    provider: '',
    model: '',
    reasoning: '',
    thoroughness: '',
    providers: [] as Provider[],
    levels: [] as ReturnType<typeof levels>,
    error: '',
  }
}
function present(scope: ReturnType<typeof empty>, agent: Wire, providers: Provider[], account: string) {
  const {model, modelProvider: provider, reasoningLevel, thoroughness} = agent.definition
  return {
    ...scope,
    provider,
    model,
    reasoning: reasoningLevel || '',
    thoroughness: thoroughness || 'normal',
    providers,
    levels: levels(providers.find((p) => p.id === provider)?.logo || '', model),
    canWrite:
      agent.accessRole === 'owner' ||
      agent.accessRole === 'writer' ||
      (agent.accessRole === undefined && agent.account === account),
  }
}

export function settingsSources(rpc: RPC) {
  // Metadata for the open visit only. Model refresh requests bypass the provider's catalog cache,
  // not every other provider's list. Never key a shared agent's providers by viewer alone.
  let catalog: {owner: string; providers: Provider[]} | undefined
  const writes = new Map<string, Promise<ReturnType<typeof empty>>>()

  async function readProviders(args: LoadArgs, store: any) {
    const [agentId, account, server, visit, now] = args
    const reply = await rpc(store, server, account, {_: 'ListModelProviders', agentId}, now)
    if (reply._ !== 'ListModelProvidersResponse' || !Array.isArray(reply.providers))
      throw new Error('Invalid provider reply')
    const providers = reply.providers.map((p: Wire): Provider => {
      if (typeof p.name !== 'string' || typeof p.type !== 'string') throw new Error('Invalid provider')
      return {id: p.name, label: p.name, logo: p.type}
    })
    catalog = {owner: settingsOwner(server, account, agentId, visit), providers}
    return providers
  }
  async function readAgent([agentId, account, server, , now]: LoadArgs, store: any) {
    return agentFrom(await rpc(store, server, account, {_: 'GetAgent', agentId}, now), agentId)
  }
  async function snapshot(args: LoadArgs, store: any) {
    const [agent, providers] = await Promise.all([readAgent(args, store), readProviders(args, store)])
    return {agent, providers}
  }
  async function agentsLoadSettings(args: LoadArgs, store: any) {
    const [agentId, account, server, visit] = args
    const state = empty(settingsOwner(server, account, agentId, visit), server)
    if (!agentId || !account || !server) return state
    try {
      const {agent, providers} = await snapshot(args, store)
      return present(state, agent, providers, account)
    } catch {
      return {...state, error: "Couldn't load settings. Try again."}
    }
  }
  async function agentsSettingsModels(
    [provider, account, server, agentId, visit, refresh, now]: ModelsArgs,
    store: any,
  ) {
    const scope = settingsOwner(server, account, agentId, visit)
    const owner = `${scope}|${provider}|${refresh}`
    if (!provider || !agentId || !account || !server) return {owner, models: [], error: ''}
    try {
      const [providers, reply] = await Promise.all([
        catalog?.owner === scope ? catalog.providers : readProviders([agentId, account, server, visit, now], store),
        rpc(store, server, account, {_: 'ListProviderModels', agentId, provider, refresh: refresh > 0}, now),
      ])
      const p = providers.find((p) => p.id === provider)
      if (!p || reply._ !== 'ListProviderModelsResponse' || !Array.isArray(reply.models))
        throw new Error('Invalid model reply')
      const models = curateProviderModels(reply.models, p.logo).all.map((m) => ({
        id: m.id,
        label: modelLabel(m),
        levels: levels(p.logo, m.id),
      }))
      return {owner, models, error: ''}
    } catch {
      return {owner, models: [], error: "Couldn't load models. Try again."}
    }
  }
  async function save(args: SaveArgs, store: any) {
    const [agentId, account, server, visit, provider, model, reasoning, thoroughness, now] = args
    const scope = empty(settingsOwner(server, account, agentId, visit), server)
    const readArgs: LoadArgs = [agentId, account, server, visit, now]
    if (!agentId || !account || !server) return {...scope, error: 'Select an agent and identity first.'}
    try {
      // UpdateAgent replaces the definition. Take a fresh snapshot *inside* the serial queue,
      // including opaque fields (tools, grants, enabled models, prompt, etc.).
      const {agent, providers} = await snapshot(readArgs, store)
      const confirmed = present(scope, agent, providers, account)
      if (!confirmed.canWrite) return {...confirmed, error: 'You do not have permission to change settings.'}
      const p = providers.find((p) => p.id === provider)
      if (!p || !model || !['quick', 'normal', 'deep'].includes(thoroughness))
        return {...confirmed, error: 'Choose a configured provider, model and thoroughness.'}
      const definition: Wire = {...agent.definition, modelProvider: provider, model}
      if (reasoning && levels(p.logo, model).some((l) => l.id === reasoning)) definition.reasoningLevel = reasoning
      else delete definition.reasoningLevel
      if (thoroughness !== confirmed.thoroughness) definition.thoroughness = thoroughness
      try {
        const reply = await rpc(store, server, account, {_: 'UpdateAgent', agentId, definition}, now, 'command')
        return present(scope, agentFrom(reply, agentId), providers, account)
      } catch (error) {
        if (error instanceof AgentRequestRejection) {
          return {
            ...confirmed,
            error:
              error.status === 403
                ? 'Permission denied by the agent server.'
                : 'The agent server rejected these settings.',
          }
        }
        // No usable acknowledgement: never replay the write or report Saved, even if it landed.
        const current = await agentsLoadSettings(readArgs, store)
        return {
          ...current,
          error: current.error
            ? 'Save not confirmed. Reload settings before trying again.'
            : 'Save not confirmed. Showing settings read back from the server.',
        }
      }
    } catch {
      return {...scope, error: 'Could not read settings before saving. Try again.'}
    }
  }
  async function agentsSaveSettings(args: SaveArgs, store: any) {
    const [agentId, , server] = args
    // Serialize even if the same agent is reopened (new visit) or another local writer is selected.
    const key = JSON.stringify([server, agentId])
    const previous = writes.get(key)
    const pending = previous ? previous.then(() => save(args, store)) : save(args, store)
    writes.set(key, pending)
    try {
      return await pending
    } finally {
      if (writes.get(key) === pending) writes.delete(key)
    }
  }
  return {agentsLoadSettings, agentsSettingsModels, agentsSaveSettings}
}
