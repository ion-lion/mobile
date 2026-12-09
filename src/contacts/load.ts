import {cidFromBytes} from '../crypto/blob'
import {signContactName, type ContactSubscribe} from '../crypto/contact'
import {principalFromEd25519, yieldCryptoTurn} from '../crypto/primitives'
import {signerFor, type SecretStore} from '../identity/index'
import {parseSeedAddress} from '../read/address'
import {decodeEnvelope} from '../read/superjson'

export type ContactRow = {id: string; account: string; subject: string; name: string; subscribe?: ContactSubscribe}

import {encode} from '../crypto/cbor'
import {api, apiUrl} from '../read/client'
import {contactRows, type ContactRow as ContactListRow, type PublicAccount} from './model'

const CONTACTS_ERROR = "Couldn't load contacts."
const DIRECTORY_PAGE_SIZE = 100
// AccountContacts hides the daemon's continuation token and returns only its first page of 100 records.
const CONTACTS_PAGE_LIMIT = 100
const ACCOUNT_CONCURRENCY = 6

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(CONTACTS_ERROR)
  return value as Record<string, unknown>
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function publicAccount(id: string, metadata: unknown): PublicAccount {
  const fields = metadata == null ? {} : object(metadata)
  return {id, name: text(fields.name), icon: text(fields.icon)}
}

type SavedContacts = {names: Map<string, string>; partial: boolean}

/**
 * AccountContacts order is newest first; preserve the first nonempty name for each subject. A full page may hide older
 * records (the server drops the continuation token), so it is reported as `partial` rather than as the whole list;
 * desktop shows the same first page.
 */
async function savedContacts(server: string, owner: string): Promise<SavedContacts> {
  const names = new Map<string, string>()
  if (!owner) return {names, partial: false}
  const result: unknown = await api(server, 'AccountContacts', {__value: owner})
  if (!Array.isArray(result)) throw new Error(CONTACTS_ERROR)
  for (const value of result) {
    const entry = object(value)
    const account = text(entry.account)
    if (!account) throw new Error(CONTACTS_ERROR)
    if (account !== owner) continue
    const id = text(entry.subject)
    if (!id) throw new Error(CONTACTS_ERROR)
    const name = text(entry.name)
    const subscribe = entry.subscribe == null ? {} : object(entry.subscribe)
    // Desktop treats records without an enabled flag as legacy profile follows.
    const follows = subscribe.profile === true || subscribe.site !== true
    if ((name || follows) && !names.get(id)) names.set(id, name)
  }
  return {names, partial: result.length >= CONTACTS_PAGE_LIMIT}
}

async function savedAccounts(server: string, ids: Iterable<string>): Promise<PublicAccount[]> {
  const accounts: PublicAccount[] = []
  const subjects = [...ids]
  for (let i = 0; i < subjects.length; i += ACCOUNT_CONCURRENCY) {
    const batch = await Promise.all(
      subjects.slice(i, i + ACCOUNT_CONCURRENCY).map(async (id) => {
        const reply = object(await api(server, 'Account', {id}))
        // A saved subject can outlive the indexed public profile; keep its ID/local label.
        if (reply.type === 'account-not-found') return publicAccount(id, null)
        if (reply.type !== 'account') throw new Error(CONTACTS_ERROR)
        return publicAccount(id, reply.metadata)
      }),
    )
    accounts.push(...batch)
  }
  return accounts
}

async function directoryAccounts(server: string): Promise<Map<string, PublicAccount>> {
  const accounts = new Map<string, PublicAccount>()
  const seen = new Set<string>()
  let pageToken = ''
  do {
    // NAME descending in the daemon is a single-key cursor on space ID. The default activity
    // order uses a compound comparison that can skip accounts sharing activity timestamps.
    const request = {
      pageSize: DIRECTORY_PAGE_SIZE,
      sortOptions: {attribute: 'NAME', descending: true},
      ...(pageToken ? {pageToken} : {}),
    }
    const response = await fetch(apiUrl(server, 'ListAccounts', {}), {
      method: 'POST',
      headers: {'Content-Type': 'application/cbor', Accept: 'application/json'},
      body: encode(request),
      exactTimeout: 15000,
    } as RequestInit)
    if (!response.ok) throw new Error(CONTACTS_ERROR)
    const page = object(await response.json())
    // Protobuf JSON omits empty repeated fields and the empty final token.
    if (Object.keys(page).some((key) => key !== 'accounts' && key !== 'nextPageToken')) throw new Error(CONTACTS_ERROR)
    const items = 'accounts' in page ? page.accounts : []
    if (!Array.isArray(items)) throw new Error(CONTACTS_ERROR)
    for (const entry of items) {
      const account = object(entry)
      const id = text(account.id)
      if (!id) throw new Error(CONTACTS_ERROR)
      // Match desktop: an agent/alias key pointing at another account is not a second person.
      if (text(account.aliasAccount)) continue
      const next = publicAccount(id, account.profile)
      const previous = accounts.get(id)
      accounts.set(id, {id, name: previous?.name || next.name, icon: previous?.icon || next.icon})
    }
    const nextPageToken = 'nextPageToken' in page ? page.nextPageToken : ''
    if (typeof nextPageToken !== 'string') throw new Error(CONTACTS_ERROR)
    pageToken = nextPageToken
    if (pageToken && seen.has(pageToken)) throw new Error(CONTACTS_ERROR)
    if (pageToken) seen.add(pageToken)
  } while (pageToken)
  return accounts
}

export type ContactsResult<Scope extends string, Visit extends string | number> = {
  server: string
  owner: string
  scope: Scope
  visit: Visit
  rows: ContactListRow[]
  /** Saved came from a full AccountContacts page, so older contacts may be missing. */
  partial: boolean
  error: string
}

/** No shared cache: Exact uses this identity/server/scope/visit to reject a stale response. */
export async function loadContacts<Scope extends string, Visit extends string | number>(
  server: string,
  owner: string,
  scope: Scope,
  visit: Visit,
): Promise<ContactsResult<Scope, Visit>> {
  const result: ContactsResult<Scope, Visit> = {server, owner, scope, visit, rows: [], partial: false, error: ''}
  try {
    const base = server.replace(/\/+$/, '')
    if (scope === 'saved') {
      const {names, partial} = await savedContacts(base, owner)
      return {...result, partial, rows: contactRows(base, 'saved', await savedAccounts(base, names.keys()), names)}
    }
    if (scope === 'all') {
      const [accounts, {names}] = await Promise.all([directoryAccounts(base), savedContacts(base, owner)])
      return {...result, rows: contactRows(base, 'all', accounts.values(), names)}
    }
    return {...result, error: CONTACTS_ERROR}
  } catch {
    return {...result, error: CONTACTS_ERROR}
  }
}

/** One account-scoped request shared by all the display surfaces, including follow-only records. */
export async function loadContactNames(server: string, account: string): Promise<ContactRow[]> {
  if (!account) return []
  const rows = await api(server, 'AccountContacts', {__value: account})
  if (
    !Array.isArray(rows) ||
    !rows.every(
      (r) =>
        r &&
        r.account === account &&
        typeof r.id === 'string' &&
        typeof r.subject === 'string' &&
        typeof r.name === 'string' &&
        (r.subscribe == null ||
          (typeof r.subscribe === 'object' &&
            !Array.isArray(r.subscribe) &&
            Object.entries(r.subscribe).every(
              ([k, v]) => (k === 'site' || k === 'profile') && typeof v === 'boolean',
            ))),
    )
  ) {
    throw new Error('The server returned unreadable contact records.')
  }
  return rows
}

function isPerson(uid: unknown): uid is string {
  if (typeof uid !== 'string') return false
  const address = parseSeedAddress(`hm://${uid}`)
  return address.kind === 'seed' && address.source.kind === 'account' && address.source.uid === uid
}

/** Read immediately before signing so a stale editor does not overwrite existing follows. */
export async function publishContactName(
  store: SecretStore,
  server: string,
  account: string,
  subject: string,
  nameInput: string,
  nowMs: number,
) {
  const name = nameInput.trim()
  const reply = {ok: false, error: '', account, subject, name}
  try {
    if (!isPerson(subject) || account === subject) throw new Error('Choose another person.')
    if (new TextEncoder().encode(name).length > 256) throw new Error('Contact names must be at most 256 UTF-8 bytes.')
    const rows = await loadContactNames(server, account)
    const matches = rows.filter((row) => row.subject === subject)
    if (matches.length > 1) throw new Error('More than one contact record matches this person.')
    const previous = matches[0]
    // AccountContacts exposes only the daemon's first 100 records, without its continuation token.
    if (!previous && rows.length >= 100) throw new Error('Cannot verify whether this contact already exists.')
    const key = signerFor(store, account)
    if (!key) throw new Error('This identity is no longer on this device.')
    if ((!previous && !name) || previous?.name === name) return {...reply, ok: true}
    await yieldCryptoTurn()
    const data = await signContactName(
      {principal: principalFromEd25519(key.publicKey), sign: async (b) => key.sign(b)},
      subject,
      name,
      nowMs,
      previous,
    )
    const r = await fetch(`${server.replace(/\/+$/, '')}/api/PublishBlobs`, {
      method: 'POST',
      exactTimeout: 15000,
      headers: {'Content-Type': 'application/cbor', Accept: 'application/json'},
      body: encode({blobs: [{data}]}) as any,
    } as RequestInit)
    if (!r.ok) throw new Error(`The server refused the contact name (${r.status}).`)
    const receipt = decodeEnvelope(await r.json())
    if (!Array.isArray(receipt?.cids) || receipt.cids.length !== 1 || receipt.cids[0] !== cidFromBytes(data).toString())
      throw new Error('The server did not acknowledge this contact.')
    return {...reply, ok: true}
  } catch (e) {
    return {...reply, error: e instanceof Error ? e.message : String(e)}
  }
}
