import {principalFromString} from '../../src/crypto/primitives'

// The owner is the existing synthetic identity derived from 32 bytes of 0x07.
const OWNER = 'z6MkvDqGT54cXesYGvABpF1UapVNwjCqRcafi4Px6Thv5T3Z'
const WRITER = 'z6MkiyprBRT7xXPeTZbhuapQLkG7BDNLY9FJ8MZtjjy9yYPk'
const AGENT_ID = `hm://${OWNER}/people-fixture`
const NAME = 'People Fixture'

type Collaborator = {
  accountId: string
  role: 'reader' | 'writer'
  status: 'accepted' | 'pending'
  createdAt: number
  updatedAt: number
}
type AccessRole = Collaborator['role'] | 'owner' | 'chatter'

const error = (message: string) => ({_: 'Error', message})

/** Separate from the default mock agents, sessions, and parity fixtures. */
export function createPeopleFixture(createdAt = Date.now()) {
  const collaborators = new Map<string, Collaborator>([
    [WRITER, {accountId: WRITER, role: 'writer', status: 'accepted', createdAt, updatedAt: createdAt}],
  ])
  let publicRead = false
  let publicChat = false
  let updatedAt = createdAt

  function access(account: string): AccessRole | undefined {
    if (account === OWNER) return 'owner'
    const member = collaborators.get(account)
    if (member?.status === 'accepted') return member.role
    if (publicRead) return publicChat ? 'chatter' : 'reader'
  }

  function agent(accessRole: AccessRole) {
    return {
      id: AGENT_ID,
      account: OWNER,
      definition: {
        name: NAME,
        systemPrompt: 'A fixture for agent sharing.',
        modelProvider: 'Mock provider',
        model: 'mock-1',
      },
      stateDir: '/tmp/mock-people-fixture',
      status: 'idle',
      createdAt,
      updatedAt,
      accessRole,
      publicRead,
      publicChat,
    }
  }

  function targetAccount(value: unknown) {
    if (typeof value !== 'string') return
    try {
      principalFromString(value)
      return value
    } catch {
      return
    }
  }

  return {
    // The server passes the verified envelope signer, not a value from the action.
    handle(action: Record<string, unknown>, account: string): Record<string, unknown> | undefined {
      if (action._ === 'ListAgentInvites') {
        const member = collaborators.get(account)
        if (member?.status !== 'pending') return // Use the existing empty response.
        const {role, createdAt, updatedAt} = member
        return {
          _: 'ListAgentInvitesResponse',
          invites: [{agentId: AGENT_ID, agentName: NAME, ownerAccountId: OWNER, role, createdAt, updatedAt}],
        }
      }
      if (action.agentId !== AGENT_ID) return
      switch (action._) {
        case 'GetAgent':
        case 'ListAgentCollaborators': {
          const accessRole = access(account)
          if (!accessRole) return error('Agent not found')
          if (action._ === 'GetAgent') return {_: 'GetAgentResponse', agent: agent(accessRole), sessionCount: 0}
          return {
            _: 'ListAgentCollaboratorsResponse',
            agentId: AGENT_ID,
            publicRead,
            publicChat,
            collaborators: [
              {accountId: OWNER, role: 'owner', status: 'accepted', createdAt, updatedAt},
              ...[...collaborators.values()].filter((member) => accessRole === 'owner' || member.status === 'accepted'),
            ],
          }
        }
        case 'InviteAgentCollaborator':
        case 'RemoveAgentCollaborator': {
          if (account !== OWNER) return error('Only the agent owner can change sharing.')
          const accountId = targetAccount(action.accountId)
          if (!accountId) return error('Invalid collaborator account')
          if (accountId === OWNER) return error('Cannot change the owner.')
          if (action._ === 'RemoveAgentCollaborator') {
            if (!collaborators.delete(accountId)) return error('Collaborator not found')
            return {_: 'RemoveAgentCollaboratorResponse', agentId: AGENT_ID, accountId}
          }
          const {role} = action
          if (role !== 'reader' && role !== 'writer') return error('Collaborator role must be reader or writer')
          const previous = collaborators.get(accountId)
          const now = Date.now()
          const collaborator: Collaborator = {
            accountId,
            role,
            status: previous?.status ?? 'pending',
            createdAt: previous?.createdAt ?? now,
            updatedAt: now,
          }
          collaborators.set(accountId, collaborator)
          return {_: 'InviteAgentCollaboratorResponse', collaborator}
        }
        case 'SetAgentPublicRead':
        case 'SetAgentPublicChat': {
          if (account !== OWNER) return error('Only the agent owner can change sharing.')
          if (action._ === 'SetAgentPublicRead') {
            if (typeof action.publicRead !== 'boolean') return error('publicRead must be a boolean')
            publicRead = action.publicRead
            if (!publicRead) publicChat = false
          } else {
            if (typeof action.publicChat !== 'boolean') return error('publicChat must be a boolean')
            if (action.publicChat && !publicRead) return error('Enable public access before enabling public chat')
            publicChat = action.publicChat
          }
          updatedAt = Date.now()
          return {_: `${action._}Response`, agent: agent('owner')}
        }
      }
    },
  }
}
