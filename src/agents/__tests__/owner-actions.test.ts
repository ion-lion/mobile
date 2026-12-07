import {describe, expect, test} from 'bun:test'
import {canManageMountedAgent, renameAccount, sameRenameAccount} from '../owner-actions'

const space = 'z6MkOwner'
const agentId = `hm://${space}/draft-agent`
const owned = {live: true, agentId, selectedAccount: space, space, agent: {id: agentId, account: space, accessRole: 'owner'}}

describe('mounted agent owner actions', () => {
  test('requires the live page, the exact runtime agent and both ownership checks', () => {
    expect(canManageMountedAgent(owned)).toBe(true)
    for (const input of [
      {...owned, live: false},
      {...owned, agent: undefined},
      {...owned, selectedAccount: 'signing-account'},
      {...owned, space: 'another-space'},
      {...owned, agentId: 'legacy-id'},
      {...owned, agent: {...owned.agent, id: `${agentId}-other`}},
      {...owned, agent: {...owned.agent, accessRole: 'writer'}},
      {...owned, agent: {...owned.agent, accessRole: 'reader'}},
      {...owned, agent: {...owned.agent, account: 'another-owner'}},
    ]) expect(canManageMountedAgent(input)).toBe(false)
  })

  const target = {id: agentId, definition: {signingKey: 'primary', signingKeys: ['backup', 'primary']}}
  const identities = [{name: 'primary', accountId: 'one'}, {name: 'alias', accountId: 'one'}, {name: 'backup', accountId: 'two'}]
  test('keeps a dedicated account only when no other agent uses it', () => {
    const dedicated = renameAccount(target, [target], identities)
    expect(dedicated).toEqual({kind: 'dedicated', key: 'primary', accountId: 'one'})
    const sibling = {id: 'sibling', definition: {signingKeys: ['backup', 'alias']}}
    const shared = renameAccount(target, [target, sibling], identities)
    expect(shared).toEqual({kind: 'shared', key: 'primary', accountId: 'one'})
    expect(sameRenameAccount(dedicated, shared)).toBe(false)
    expect(sameRenameAccount(shared, {kind: 'shared', key: 'primary', accountId: 'new-account'})).toBe(false)
    expect(sameRenameAccount(shared, {...shared})).toBe(true)
  })

  test('supports a legacy key and falls back from an explicitly disabled key', () => {
    expect(renameAccount({...target, definition: {signingKey: 'primary'}}, [], identities).kind).toBe('dedicated')
    expect(renameAccount({...target, definition: {signingKey: 'disabled', signingKeys: ['backup']}}, [], identities))
      .toEqual({kind: 'dedicated', key: 'backup', accountId: 'two'})
  })

  test('distinguishes an unlinked account from an unresolved signing key', () => {
    expect(renameAccount({...target, definition: {}}, [], identities)).toEqual({kind: 'none'})
    expect(() => renameAccount(target, [], [])).toThrow("Couldn't verify the agent's signing account")
    const unresolved = {id: 'sibling', definition: {signingKeys: ['unknown']}}
    expect(() => renameAccount(target, [unresolved], identities)).toThrow("Couldn't verify whether another agent")
  })
})
