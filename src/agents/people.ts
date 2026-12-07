import {principalFromString} from '../crypto/primitives'
import type {SecretStore} from '../identity/index'
import {parseSeedAddress} from '../read/address'
import type {Wire} from './model'
import {
  agentWriteScopeOf,
  grantDocumentWriter,
  loadDocumentPeople,
  loadPeopleAccount,
  searchPeopleAccounts,
  type DocumentGrant,
} from './people-doc'

// Exact source ABI. A visit is the opaque trail token (not a document URL). Echo all five
// context fields so a late response for another visit, signer or environment can be discarded.
// The caller enables People only on a verified, configured runtime's signed agent page.
type ContextArgs = [server: string, account: string, visit: string, agentId: string, docServer: string]
type Context = ReturnType<typeof context>
function context([server, account, visit, agentId, docServer]: ContextArgs) {
  return {visit, agentId, account, server, docServer}
}
type Row = {
  uid: string
  name: string
  icon: string
  role: 'owner' | 'writer' | 'reader' | 'document'
  pending: boolean
  documentWriter: boolean
}
function empty(c: Context) {
  return {
    ...c,
    status: 'idle',
    error: '',
    message: '',
    retryUid: '',
    owner: false,
    spaceOwner: false,
    publicRead: false,
    publicChat: false,
    writersAvailable: false,
    scope: 'unavailable',
    rows: [] as Row[],
  }
}
type Snapshot = ReturnType<typeof empty>
type Request = (
  store: SecretStore,
  server: string,
  account: string,
  action: Wire,
  now: number,
  kind?: 'read' | 'command',
) => Promise<Wire>
type Send = (action: Wire, command?: boolean) => Promise<Wire>
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e))
function fail(text: string): never {
  throw new Error(text)
}
function target(c: Context) {
  const id = parseSeedAddress(c.agentId)
  if (
    !c.server ||
    !c.account ||
    !c.visit ||
    !c.docServer ||
    !c.agentId.startsWith('hm://') ||
    c.agentId.endsWith('/') ||
    id.kind !== 'seed' ||
    id.source.kind !== 'account' ||
    !['publication', 'resource'].includes(id.target.kind) ||
    id.rawQuery !== null ||
    id.rawFragment !== null
  )
    fail('Choose a signed agent document.')
  return id.source.uid
}

/** Runtime membership is authoritative only for this agent, never for the document. Reject an
 * inconsistent roster rather than deriving permissions or confirming removal from a missing row. */
async function runtime(c: Context, send: Send) {
  const space = target(c)
  const {agentId} = c
  const [detail, list] = await Promise.all([
    send({_: 'GetAgent', agentId}),
    send({_: 'ListAgentCollaborators', agentId}),
  ])
  const a = detail.agent
  if (detail._ !== 'GetAgentResponse' || a?.id !== agentId || !a.account) fail('Could not verify this agent.')
  if (
    list._ !== 'ListAgentCollaboratorsResponse' ||
    list.agentId !== agentId ||
    !Array.isArray(list.collaborators) ||
    typeof list.publicRead !== 'boolean' ||
    typeof list.publicChat !== 'boolean' ||
    (list.publicChat && !list.publicRead)
  )
    fail('Invalid agent access response.')
  const rows = new Map<string, Row>()
  const seen = new Set<string>()
  const owner = c.account === a.account && (a.accessRole === 'owner' || a.accessRole === undefined)
  for (const member of list.collaborators) {
    const uid = member?.accountId
    if (
      typeof uid !== 'string' ||
      !uid ||
      seen.has(uid) ||
      !['accepted', 'pending'].includes(member.status) ||
      !['reader', 'writer', 'owner'].includes(member.role) ||
      (member.role === 'owner') !== (uid === a.account) ||
      (member.role === 'owner' && member.status !== 'accepted')
    )
      fail('Invalid collaborator list.')
    seen.add(uid)
    if (owner || member.status !== 'pending')
      rows.set(uid, {
        uid,
        role: member.role,
        name: uid,
        icon: '',
        pending: member.status === 'pending',
        documentWriter: false,
      })
  }
  if (rows.get(a.account)?.role !== 'owner') fail('Could not verify the agent owner.')
  const snapshot: Snapshot = {
    ...empty(c),
    status: 'ready',
    owner,
    spaceOwner: space === c.account,
    rows: [...rows.values()],
    publicRead: list.publicRead,
    publicChat: list.publicChat,
  }
  return {snapshot, definition: a.definition}
}

async function signingAccounts(definition: Wire | undefined, agentId: string, send: Send): Promise<string[] | null> {
  if (!definition) return null
  const keys = definition.signingKeys?.length
    ? definition.signingKeys
    : definition.signingKey
      ? [definition.signingKey]
      : []
  if (!Array.isArray(keys)) return null
  if (!keys.length) return []
  const identities = await send({_: 'ListSigningIdentities', agentId})
  if (identities._ !== 'ListSigningIdentitiesResponse' || !Array.isArray(identities.identities)) return null
  const ids = keys.map((name) => identities.identities.find((i: Wire) => i?.name === name)?.accountId)
  return ids.every((id) => typeof id === 'string' && id) ? ids : null
}

async function mergeDocument(s: Snapshot, definition: Wire | undefined, send: Send, confirmedGrants?: DocumentGrant[]) {
  const [grants, signing] = await Promise.all([
    confirmedGrants ?? loadDocumentPeople(s.docServer, s.agentId).catch(() => null),
    signingAccounts(definition, s.agentId, send).catch(() => null),
  ])
  if (!grants) return {...s, error: 'Document writers are unavailable.'}
  const writers = new Set(grants.map((g) => g.uid))
  const rows = s.rows
    .filter((row) => row.role !== 'document')
    .map((row) => ({...row, documentWriter: writers.has(row.uid)}))
  const members = new Set(rows.map((row) => row.uid))
  if (signing)
    for (const uid of writers) {
      if (!members.has(uid) && !signing.includes(uid))
        rows.push({uid, name: uid, icon: '', role: 'document', pending: false, documentWriter: true})
    }
  return {
    ...s,
    rows,
    error: signing ? '' : 'Agent signing identities are unavailable.',
    writersAvailable: true,
    scope: signing ? agentWriteScopeOf(grants, signing, s.agentId) : 'unavailable',
  }
}
async function profiles(s: Snapshot) {
  // Bound concurrent account reads even for a large roster. A missing profile never loses a member.
  for (let i = 0; i < s.rows.length; i += 8)
    await Promise.all(
      s.rows.slice(i, i + 8).map(async (row) => {
        const profile = await loadPeopleAccount(s.docServer, row.uid).catch(() => null)
        if (profile) {
          row.name = profile.name
          row.icon = profile.avatar
        }
      }),
    )
  return s
}

const labels: Record<string, string> = {
  invite: 'invite collaborator',
  role: 'change role',
  remove: 'remove member',
  cancel: 'cancel invitation',
  read: 'change public access',
  chat: 'change public access',
  grant: 'finish document access',
}
function actionFor(s: Snapshot, operation: string, uid: string, role: string, value: boolean): Wire {
  const {agentId} = s
  if (operation === 'read' || operation === 'chat') {
    if (typeof value !== 'boolean') fail('Choose on or off.')
    if (operation === 'chat' && value && !s.publicRead) fail('Public access must be on first.')
    return operation === 'read'
      ? {_: 'SetAgentPublicRead', agentId, publicRead: value}
      : {_: 'SetAgentPublicChat', agentId, publicChat: value}
  }
  principalFromString(uid)
  const row = s.rows.find((r) => r.uid === uid)
  if (row?.role === 'owner') fail('Cannot change the owner.')
  if (operation === 'invite' || operation === 'role') {
    if (!['writer', 'reader'].includes(role)) fail('Choose a collaborator role.')
    if (operation === 'invite' ? !!row : !row || row.role === role) fail('Membership has changed. Reload people.')
    return {_: 'InviteAgentCollaborator', agentId, accountId: uid, role}
  }
  if (operation === 'cancel' || operation === 'remove') {
    if (!row || row.pending !== (operation === 'cancel')) fail('Membership has changed. Reload people.')
    return {_: 'RemoveAgentCollaborator', agentId, accountId: uid}
  }
  return fail('Unknown sharing operation.')
}
function confirmed(s: Snapshot, op: string, uid: string, role: string, value: boolean, before: Snapshot) {
  const row = s.rows.find((r) => r.uid === uid)
  if (op === 'read') return s.publicRead === value && s.publicChat === (value && before.publicChat)
  if (op === 'chat') return s.publicRead === before.publicRead && s.publicChat === value
  if (op === 'remove' || op === 'cancel') return !row
  return row?.role === role && (op === 'invite' || before.rows.find((r) => r.uid === uid)?.pending || !row.pending)
}
const success: Record<string, string> = {
  invite: 'Invitation sent',
  role: 'Role changed',
  remove: 'Member removed',
  cancel: 'Invitation canceled',
  read: 'Public access updated',
  chat: 'Public chat updated',
  grant: 'Document access confirmed',
}

export function peopleSources(request: Request) {
  // A grant retry is the second half of one explicit editor operation, not a standalone capability
  // publisher. Never trust a row/role passed back by the UI. Forget intents across process restarts.
  const unfinished = new Set<string>()
  const key = (c: Context, uid: string) => JSON.stringify([c.server, c.account, c.visit, c.agentId, c.docServer, uid])
  function remember(id: string) {
    unfinished.add(id)
    if (unfinished.size > 64) unfinished.delete(unfinished.values().next().value!)
  }
  function bind(c: Context, store: SecretStore, now: number, fresh: boolean): Send {
    if (!Number.isFinite(now)) fail('Invalid signed action timestamp.')
    return (action, command) => request(store, c.server, c.account, action, now, fresh || command ? 'command' : 'read')
  }
  return {
    agentsPeople: async (args: [...ContextArgs, enabled: boolean, now: number], store: SecretStore) => {
      const [server, account, visit, agentId, docServer, enabled, now] = args
      const c = context([server, account, visit, agentId, docServer])
      if (!enabled || !account || !visit) return empty(c)
      let send: Send | undefined
      try {
        send = bind(c, store, now, false)
        const {snapshot, definition} = await runtime(c, send)
        const s = await mergeDocument(snapshot, definition, send)
        if (s.owner)
          s.retryUid =
            s.rows.find((r) => r.role === 'writer' && !r.documentWriter && unfinished.has(key(c, r.uid)))?.uid || ''
        return await profiles(s)
      } catch (e) {
        if (send && reason(e) === 'Agent not found') {
          try {
            const list = await send({_: 'ListAgentInvites'})
            if (list._ === 'ListAgentInvitesResponse' && Array.isArray(list.invites))
              return {...empty(c), status: list.invites.some((invite: Wire) => invite?.agentId === agentId) ? 'invited' : 'denied'}
          } catch (error) {
            return {...empty(c), status: 'error', error: `Could not check invitations: ${reason(error)}`}
          }
          return {...empty(c), status: 'error', error: 'Could not verify invitations.'}
        }
        return {...empty(c), status: 'error', error: reason(e)}
      }
    },
    agentsPeopleChange: async (
      args: [...ContextArgs, operation: string, uid: string, role: string, value: boolean, now: number],
      store: SecretStore,
    ) => {
      const [server, account, visit, agentId, docServer, operation, uid, role, value, now] = args
      const c = context([server, account, visit, agentId, docServer])
      let s = empty(c)
      let definition: Wire | undefined
      let send: Send | undefined
      try {
        send = bind(c, store, now, true)
        const before = await runtime(c, send)
        s = before.snapshot
        definition = before.definition
        if (!s.owner) fail('Only the agent owner can change sharing.')
        const id = key(c, uid)
        const editor = operation === 'grant' || ((operation === 'invite' || operation === 'role') && role === 'writer')
        if (operation !== 'grant') {
          const action = actionFor(s, operation, uid, role, value)
          // Remember the requested second step even if the runtime accepted the invitation but its readback times out.
          if (editor && s.spaceOwner) remember(id)
          let problem = ''
          try {
            const reply = await send(action, true)
            if (reply._ !== action._ + 'Response') problem = 'Unexpected server response.'
          } catch (e) {
            problem = reason(e)
          }
          // Even a timeout can mean committed. Never repeat a command to learn its outcome.
          // If readback itself fails, discard pre-write permissions and public flags.
          s = empty(c)
          const after = await runtime(c, send)
          s = after.snapshot
          definition = after.definition
          if (!s.owner || !confirmed(s, operation, uid, role, value, before.snapshot)) {
            if (editor) unfinished.delete(id)
            fail(problem || 'Change not confirmed. Reload people before retrying.')
          }
          if (!editor && ['role', 'remove', 'cancel'].includes(operation)) unfinished.delete(id)
        } else if (
          !uid ||
          !unfinished.has(id) ||
          !s.spaceOwner ||
          !s.rows.some((r) => r.uid === uid && r.role === 'writer')
        ) {
          unfinished.delete(id)
          fail('No confirmed editor operation to finish for this account.')
        }
        s = await mergeDocument(s, definition, send)
        if (editor && s.spaceOwner) {
          const row = s.rows.find((r) => r.uid === uid)!
          if (!row.documentWriter) {
            try {
              const grants = await grantDocumentWriter(docServer, agentId, uid, account, store, now)
              s = await mergeDocument(s, definition, send, grants)
            } catch (e) {
              s.retryUid = uid
              s.message = 'Agent editor access confirmed.'
              fail(`Document write access was not confirmed: ${reason(e)}`)
            }
          }
          unfinished.delete(id)
        }
        s.message = success[operation] || ''
        if (editor && !s.spaceOwner && !s.rows.find((r) => r.uid === uid)?.documentWriter)
          s.message += '. Only the space owner can grant document access.'
      } catch (e) {
        if (s.status === 'idle') s.status = 'error'
        if (send && s.status === 'ready' && !s.writersAvailable && !s.retryUid)
          s = await mergeDocument(s, definition, send)
        s.error = `Could not ${labels[operation] || 'change sharing'}: ${reason(e)}`
      }
      return profiles(s)
    },
    agentsPeopleSearch: async ([server, query]: [string, string]) => {
      try {
        const accounts = (await searchPeopleAccounts(server, query)).map(({uid, name, avatar}) => ({
          uid,
          name,
          icon: avatar,
        }))
        return {query, server, accounts, error: ''}
      } catch (e) {
        return {query, server, accounts: [], error: reason(e)}
      }
    },
  }
}
