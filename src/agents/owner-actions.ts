// Policy shared by the page menu and the submit-time check. Never infer ownership
// from the account that the agent uses to sign documents.
export function canManageMountedAgent(input: {
  live: boolean
  agentId: string
  selectedAccount: string
  space: string
  agent?: {id: string; account: string; accessRole?: string}
}): boolean {
  const {live, agentId, selectedAccount, space, agent} = input
  return (
    live &&
    !!selectedAccount &&
    selectedAccount === space &&
    agentId.startsWith(`hm://${space}/`) &&
    agent?.id === agentId &&
    agent.account === selectedAccount &&
    agent.accessRole === 'owner'
  )
}

type Definition = {signingKey?: string; signingKeys?: string[]}
type Identity = {name: string; accountId?: string}

export type RenameAccount =
  | {kind: 'none'}
  | {kind: 'shared'; key: string; accountId: string}
  | {kind: 'dedicated'; key: string; accountId: string}

function keys(definition: Definition): string[] {
  if (definition.signingKeys?.length) return definition.signingKeys
  return definition.signingKey ? [definition.signingKey] : []
}

/** Use the owning agent server's fresh list of agents owned by this account, not the panel cache. */
export function renameAccount(
  target: {id: string; definition: Definition},
  ownedAgents: readonly {id: string; definition: Definition}[],
  identities: readonly Identity[],
): RenameAccount {
  const enabled = keys(target.definition)
  const explicit = target.definition.signingKey
  const key = explicit && enabled.includes(explicit) ? explicit : enabled[0]
  if (!key) return {kind: 'none'}
  const accountByKey = new Map(identities.map((identity) => [identity.name, identity.accountId]))
  const accountId = accountByKey.get(key)
  if (!accountId) throw new Error("Couldn't verify the agent's signing account.")
  // An account can be attached to another agent through an alias or as a secondary key.
  const otherKeys = ownedAgents.filter((other) => other.id !== target.id).flatMap((other) => keys(other.definition))
  const shared = otherKeys.some((otherKey) => accountByKey.get(otherKey) === accountId)
  if (!shared && otherKeys.some((otherKey) => !accountByKey.get(otherKey))) {
    throw new Error("Couldn't verify whether another agent shares this account.")
  }
  return {kind: shared ? 'shared' : 'dedicated', key, accountId}
}

/** A changed role, account, or key needs a new confirmation, not a silent write. */
export function sameRenameAccount(shown: RenameAccount, fresh: RenameAccount): boolean {
  if (shown.kind === 'none' || fresh.kind === 'none') return shown.kind === fresh.kind
  return shown.kind === fresh.kind && shown.key === fresh.key && shown.accountId === fresh.accountId
}
