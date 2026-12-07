import {principalFromEd25519, yieldCryptoTurn} from '../crypto/index'
import {signerFor, type SecretStore} from '../identity/index'
import {runtimeUrl} from '../read/agent'
import {safeAgentSecretTarget} from './envelope'
import type {Wire} from './model'
import {canManageMountedAgent, renameAccount, sameRenameAccount} from './owner-actions'
import {exactId, mountPath, prepareMountWrite, publishMount, readMount, resource, type Target} from './mount-document'

/** A decoded protocol denial, not a transport failure or an ambiguous upstream error. */
export class AgentRequestDenied extends Error {}

type Action = (action: Wire) => Promise<Wire>
export type MountArgs = [string, string, string, string, string, string]
const inFlight = new Set<string>()
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

function target([base, account, context, id, advertised, documentServer]: MountArgs, now: number): Target {
  const path = mountPath(id, account)
  if (!path || !context || !Number.isFinite(now) || now <= 0)
    throw new Error('Choose the live agent page in its owning space.')
  if (!base || base !== runtimeUrl(base) || base !== runtimeUrl(advertised) || !safeAgentSecretTarget(base))
    throw new Error('The mounted runtime does not match the configured agent server.')
  const server = documentServer.replace(/\/+$/, '')
  if (!runtimeUrl(server) || !safeAgentSecretTarget(server)) throw new Error('Choose a secure Seed document server.')
  return {base, account, id, server, path}
}

function validDefinition(value: any) {
  return (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (value.signingKey === undefined || typeof value.signingKey === 'string') &&
    (value.signingKeys === undefined ||
      (Array.isArray(value.signingKeys) && value.signingKeys.every((k: any) => typeof k === 'string' && k)))
  )
}
async function ownedAgent(t: Target, send: Action) {
  const response = await send({_: 'GetAgent', agentId: t.id})
  const agent = response.agent
  if (
    response._ !== 'GetAgentResponse' ||
    !canManageMountedAgent({live: true, agentId: t.id, selectedAccount: t.account, space: t.account, agent}) ||
    !validDefinition(agent.definition)
  )
    throw new Error('Could not confirm ownership of this agent.')
  return agent
}
async function listAgents(send: Action): Promise<Wire[]> {
  const list = await send({_: 'ListAgents'})
  if (
    list._ !== 'ListAgentsResponse' ||
    !Array.isArray(list.agents) ||
    list.agents.some(
      (a: any) => !a || typeof a.id !== 'string' || !a.id || typeof a.account !== 'string' || !a.account,
    ) ||
    new Set(list.agents.map((a: any) => a.id)).size !== list.agents.length
  )
    throw new Error('Could not verify the agent list.')
  return list.agents
}
async function sharing(t: Target, agent: Wire, send: Action) {
  const agents = await listAgents(send)
  const owned = agents.filter((a) => a.account === t.account)
  if (
    !owned.some((a) => a.id === t.id) ||
    owned.some((a) => a.accessRole !== 'owner' || !validDefinition(a.definition))
  )
    throw new Error('Could not verify all agents owned by this identity.')
  const list = await send({_: 'ListSigningIdentities'})
  const ids = list.identities
  if (
    list._ !== 'ListSigningIdentitiesResponse' ||
    !Array.isArray(ids) ||
    ids.some(
      (i) =>
        !i ||
        typeof i.name !== 'string' ||
        !i.name ||
        (i.accountId !== undefined && (typeof i.accountId !== 'string' || !i.accountId)),
    ) ||
    new Set(ids.map((i) => i.name)).size !== ids.length
  )
    throw new Error('Could not verify the signing accounts.')
  const others = owned.map((a) => ({id: a.id, definition: a.definition}))
  const status = renameAccount({id: t.id, definition: agent.definition}, others, ids)
  if (!sameRenameAccount(status, renameAccount(others.find((a) => a.id === t.id)!, others, ids)))
    throw new Error('The signing account changed while loading.')
  return status
}

/** The confirmation token names the presentation context, exact mount revision and account consequence. */
export async function mountAction(
  args: MountArgs,
  now: number,
  store: SecretStore,
  send: Action,
  write?: {operation: string; name: string; shownToken: string},
) {
  const context = args[2]
  const result = {context, kind: '', token: '', title: '', error: ''}
  let lock = ''
  let uncertain = ''
  let t: Target | undefined
  try {
    t = target(args, now)
    const key = signerFor(store, t.account)
    if (!key) throw new Error('The selected owner key is no longer on this device.')
    if (write) {
      if (write.operation !== 'rename' && write.operation !== 'delete') throw new Error('Unknown agent operation.')
      const id = JSON.stringify([t.base, t.id])
      if (inFlight.has(id)) throw new Error('An action on this agent is already in progress.')
      inFlight.add(id)
      lock = id
    }
    const doc = await readMount(t)
    const agent = await ownedAgent(t, send)
    result.title = doc.title
    const signer = {principal: principalFromEd25519(key.publicKey), sign: async (b: Uint8Array) => key.sign(b)}
    if (write?.operation === 'delete') {
      // Prepare before deleting the runtime. Never delete a runtime when its Ref cannot be built.
      const blobs = await prepareMountWrite(t, doc, signer, now)
      uncertain = 'Runtime deletion was not confirmed.'
      const deleted = await send({_: 'DeleteAgent', agentId: t.id}).catch((e) => {
        if (e instanceof AgentRequestDenied) uncertain = ''
        throw e
      })
      if (deleted._ !== 'DeleteAgentResponse' || deleted.agentId !== t.id)
        throw new Error('Unexpected runtime response.')
      uncertain = 'The runtime acknowledged deletion, but the complete deletion was not confirmed.'
      if ((await listAgents(send)).some((a) => a.id === t!.id))
        throw new Error('The runtime is still listed; the document was left in place.')
      if (JSON.stringify(await readMount(t)) !== JSON.stringify(doc))
        throw new Error('The mount changed during deletion.')
      await publishMount(t, blobs)
      const dead = await resource(t)
      if (dead?.type !== 'tombstone' || !exactId(t, dead.id)) throw new Error('No matching document tombstone.')
      if ((await listAgents(send)).some((a) => a.id === t!.id)) throw new Error('The runtime is still listed.')
      return {...result, kind: 'deleted'}
    }
    const status = await sharing(t, agent, send)
    const token = JSON.stringify([context, t.base, t.account, t.id, t.server, doc, status])
    if (!write) return {...result, kind: status.kind, token}
    if (write.shownToken !== token)
      return {...result, kind: 'changed', error: 'The agent changed. Review its account status and save again.'}
    const name = write.name.trim()
    if (!name || name === doc.title.trim()) throw new Error('Enter a different, nonblank agent name.')
    if (new TextEncoder().encode(name).length > 256) throw new Error('Use an agent name of 256 bytes or fewer.')
    await yieldCryptoTurn()
    const blobs = await prepareMountWrite(t, doc, signer, now, name)
    uncertain = 'The document title change was not confirmed.'
    await publishMount(t, blobs)
    const fresh = await readMount(t)
    if (
      fresh.title !== name ||
      fresh.genesis !== doc.genesis ||
      fresh.generation !== doc.generation ||
      !fresh.version.split('.').includes(blobs.blobs[0]?.cid ?? '')
    )
      throw new Error('The new title is not visible at the same mount.')
    if (status.kind === 'dedicated') {
      uncertain = 'The agent title changed, but the account rename was not confirmed.'
      if (!sameRenameAccount(status, await sharing(t, await ownedAgent(t, send), send)))
        throw new Error('The signing account changed.')
      const reply = await send({_: 'UpdateSigningIdentity', name: status.key, label: name})
      if (
        reply._ !== 'UpdateSigningIdentityResponse' ||
        reply.identity?.name !== status.key ||
        reply.identity.accountId !== status.accountId ||
        reply.identity.label !== name
      )
        throw new Error('Unexpected signing account response.')
    }
    return {...result, title: name, kind: 'renamed'}
  } catch (e) {
    if (uncertain && t) {
      // Do not replay an ambiguous command or use a missing runtime to authorize a tombstone.
      // Reconcile both sides for the owner; missing/denied/offline is not proof of deletion.
      const [page, runtime] = await Promise.allSettled([resource(t), listAgents(send)])
      const doc = page.status === 'fulfilled' && exactId(t, page.value?.id) ? page.value.type : 'unknown'
      const state =
        runtime.status === 'fulfilled'
          ? runtime.value.some((a) => a.id === t!.id)
            ? 'listed'
            : 'not listed'
          : 'unknown'
      return {
        ...result,
        kind: 'partial',
        error: `${uncertain} ${message(
          e,
        )} Document: ${doc}; runtime: ${state}. Do not repeat this action without checking both.`,
      }
    }
    return {...result, error: message(e)}
  } finally {
    if (lock) inFlight.delete(lock)
  }
}
