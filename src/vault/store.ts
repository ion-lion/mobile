import {
  accountIdFromSeed,
  b64std,
  b64url,
  createEmpty,
  createRemoteSyncState,
  getUnknownFields,
  setUnknownFields,
  decrypt,
  parseEnvelope,
  serializeEnvelope,
  randomBytes,
  sealVaultState,
  openVaultState,
  unwrapDEK,
  yieldCryptoTurn,
  type State,
  type VaultEnvelope,
} from '../crypto'
import {projectConnectedSpaces} from './connected-spaces'
import {clearRemovedKeys, loadKeys, loadRemovedKeys, saveKeys, type SecretStore, type KeyMap} from '../identity'
import {
  mintPendingConnection,
  decodeConnectPayload,
  finishConnection,
  normalizeVaultOriginURL,
  type PendingConnection,
} from './connect'
import {getVaultConnect, VaultApiError, VaultTransportError} from './api'
import {runRemoteSync} from './sync'

/** Encrypted state is the only vault data written outside the Keychain. */
export const VAULT_FILE = 'app:/data/vault/envelope.json'
/**
 * An older build kept per-key sync confirmations here in plaintext (with the vault URL and user ID). It is deleted on
 * load and never written: confirmations now live only in the encrypted local state (CONFIRMED_FIELD).
 */
export const LEGACY_CONFIRMED_FILE = 'app:/data/vault/confirmed.json'
/**
 * The encrypted local state's field (an unknown CBOR field, carried by the codec) holding this device's per-key sync
 * confirmation. It is written only to this device's envelope and never uploaded: sync sees the state without it.
 */
const CONFIRMED_FIELD = 'seedMobileSyncConfirmed'
/**
 * Which identities the remote vault confirmed holding, and the exact sync revision that confirmed it: the remote
 * (url|user), its remote version and the local version that sync covered. Any mismatch reads as unconfirmed.
 */
type Confirmed = {remote: string; remoteVersion: number; syncedLocalVersion: number; ids: string[]}
/** KEK and remote credential bundles share one explicitly granted Keychain item. */
export const VAULT_SECRET = 'seed-vault-kek'
/** Minimal filesystem surface supplied by Exact or a test. */
export type VaultStorage = {
  fs: {
    mkdir(path: string): Promise<void>
    readFile(path: string): Promise<ArrayBuffer | Uint8Array>
    atomicWriteFile(path: string, data: Uint8Array): Promise<void>
    rm?(path: string): Promise<void>
  }
}
/** Public view data; never includes a seed, KEK, DEK, or remote credential secret. */
export type VaultStatus = {
  mode: string
  error: string
  locked: boolean
  connection: string
  url: string
  connectUrl: string
  expiresAt: number
  pollWarning: string
  connectError: string
  syncError: string
  localVersion: number
  remoteVersion: number
  syncedVersion: number
  lastSync: string
  ids: string[]
  /**
   * The identities the connected remote vault is confirmed to hold, per key: those in the state of the last sync (or
   * connection) that the server accepted. Only these may be called synced; an identity added since, whose upload has
   * not succeeded, is unconfirmed (the device may hold its only copy).
   */
  syncedIds: string[]
}

/** Serializes vault reads, local edits, connection completion, and remote sync. */
export class VaultStore {
  private state: State = createEmpty()
  private envelope: VaultEnvelope | null = null
  private dek: Uint8Array | null = null
  private loaded = false
  private locked = false
  private chain: Promise<unknown> = Promise.resolve()
  private pending: PendingConnection | null = null
  private generation = 0
  private confirmed: Confirmed | null = null
  /** An identity change is in memory but not yet on disk (its write failed); nothing is sent until it is. */
  private uncommitted = false
  private failures = 0
  private connectError = ''
  private warning = ''
  private error = ''
  constructor(
    private secrets: SecretStore,
    private storage: VaultStorage,
  ) {}

  /** Each operation waits for its predecessor; a refusal does not poison the queue. */
  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn)
    this.chain = next.catch(() => {})
    return next
  }

  private bundle(): Record<string, string> {
    const raw = this.secrets.get(VAULT_SECRET)
    return raw ? JSON.parse(raw) : {}
  }
  private secret(key: string): Uint8Array {
    const value = this.bundle()[key]
    if (!value) throw new Error('Vault key is missing from this device’s Keychain.')
    const decoded = b64std.decode(value)
    if (decoded.length !== 32) throw new Error('Invalid vault key length.')
    return decoded
  }
  private keep(key: string, bytes: Uint8Array): void {
    this.secrets.set(VAULT_SECRET, JSON.stringify({...this.bundle(), [key]: b64std.encode(bytes)}))
  }
  private remoteKey(): string {
    const remote = this.envelope!.remote!
    return `${remote.vaultUrl}|${remote.userId}|${remote.credentialId}`
  }
  private wrappingKey(): Uint8Array {
    return this.secret(this.envelope?.remote ? this.remoteKey() : 'local')
  }
  private async persist(): Promise<void> {
    if (!this.dek || !this.envelope) throw new Error('Unlock the vault first.')
    // The device's own sync confirmation rides in the encrypted local copy only (this.state, which sync uploads, never
    // carries it).
    const sealed = {...this.state}
    const extras = {...getUnknownFields(this.state)}
    delete extras[CONFIRMED_FIELD]
    setUnknownFields(sealed, this.confirmed ? {...extras, [CONFIRMED_FIELD]: this.confirmed} : extras)
    const {envelope} = await sealVaultState(sealed, this.wrappingKey(), {dek: this.dek})
    this.envelope = {...envelope, remote: this.envelope.remote, credentials: this.envelope.credentials}
    try {
      await this.storage.fs.mkdir('app:/data/vault')
    } catch (e) {
      if ((e as {code?: string}).code !== 'EEXIST') throw e
    }
    await this.storage.fs.atomicWriteFile(VAULT_FILE, new TextEncoder().encode(serializeEnvelope(this.envelope)))
    this.uncommitted = false
  }

  /**
   * Writes any identity change still held only in memory (its first write failed) before anything leaves the device.
   * A connection or sync sends this.state, so without this a retry could send a deletion whose confirmation withdrawal
   * never reached the disk, and a relaunch from the older file would call the key synced. Throws if the write fails.
   */
  private async commitBeforeSend(): Promise<void> {
    if (this.uncommitted) await this.persist()
  }

  private remoteName(): string {
    const r = this.envelope?.remote
    return r ? `${r.vaultUrl}|${r.userId}` : ''
  }

  /**
   * Record that the remote vault now holds exactly `state`'s identities, at the current sync revision (a sync or
   * connection it accepted). It is persisted with the envelope that records that revision, in one write.
   */
  private confirm(state: State): void {
    const r = this.envelope?.remote
    this.confirmed = r
      ? {
          remote: this.remoteName(),
          remoteVersion: r.remoteVersion,
          syncedLocalVersion: r.syncedLocalVersion,
          ids: state.accounts.map((a) => accountIdFromSeed(a.seed)),
        }
      : null
  }

  /**
   * Withdraws `id`'s sync confirmation. Called for every local change to an identity (a pending deletion, a
   * re-added key) before that change is persisted, so the same envelope write that records the change records that
   * the vault has not confirmed it: no failed write after a remote success can leave an older confirmation behind.
   */
  private unconfirm(id: string): void {
    if (this.confirmed?.ids.includes(id)) this.confirmed = {...this.confirmed, ids: this.confirmed.ids.filter((x) => x !== id)}
  }

  /** Takes this device's confirmation out of the loaded local state, so it never reaches a sync. */
  private takeConfirmed(state: State): void {
    const extras = {...getUnknownFields(state)}
    const value = extras[CONFIRMED_FIELD] as Partial<Confirmed> | undefined
    delete extras[CONFIRMED_FIELD]
    setUnknownFields(state, extras)
    this.confirmed =
      value &&
      typeof value.remote === 'string' &&
      typeof value.remoteVersion === 'number' &&
      typeof value.syncedLocalVersion === 'number' &&
      Array.isArray(value.ids)
        ? (value as Confirmed)
        : null
  }

  /** Deletes the plaintext sidecar an older build wrote (vault URL, user ID and Seed IDs). */
  private async dropLegacyConfirmed(): Promise<void> {
    try {
      await this.storage.fs.rm?.(LEGACY_CONFIRMED_FILE)
    } catch {
      // Absent already.
    }
  }

  /** Whether the confirmation was made at exactly the persisted sync revision of the connected remote. */
  private confirmedNow(): boolean {
    const r = this.envelope?.remote
    const c = this.confirmed
    return !!(
      r &&
      c &&
      c.remote === this.remoteName() &&
      c.remoteVersion === r.remoteVersion &&
      c.syncedLocalVersion === r.syncedLocalVersion
    )
  }

  /** Load ciphertext, fail closed on missing/wrong keys, then expose identities to Me. */
  async load(now: number): Promise<void> {
    if (this.loaded) return
    await this.dropLegacyConfirmed()
    try {
      let bytes: ArrayBuffer | Uint8Array | null = null
      try {
        bytes = await this.storage.fs.readFile(VAULT_FILE)
      } catch (e) {
        if ((e as {code?: string}).code !== 'ENOENT') throw e
      }
      if (bytes) {
        this.envelope = parseEnvelope(new TextDecoder().decode(bytes))
        this.dek = await unwrapDEK(this.envelope, this.wrappingKey())
        this.state = await openVaultState(this.envelope, this.wrappingKey())
        this.takeConfirmed(this.state)
        // Keep Me changes made before this package was opened, then reconcile future edits.
        await this.reconcile(now, false)
        await this.publishKeys()
      } else {
        if (!this.bundle().local) this.keep('local', randomBytes(32))
        const sealed = await sealVaultState(createEmpty(), this.secret('local'))
        this.envelope = sealed.envelope
        this.dek = sealed.dek
        await this.reconcile(now, false)
        await this.persist()
      }
      this.loaded = true
      this.error = ''
    } catch (e) {
      this.dek?.fill(0)
      this.dek = null
      this.error = `Failed to open the vault: ${message(e)}`
      throw e
    }
  }

  private async publishKeys(): Promise<void> {
    const keys: KeyMap = {}
    // A removal the vault has not recorded yet stays removed; reconcile() turns it into a tombstone.
    const removed = new Set(loadRemovedKeys(this.secrets))
    for (const account of this.state.accounts) {
      const id = accountIdFromSeed(account.seed)
      if (removed.has(id)) continue
      keys[id] = {
        privateKeyB64: b64std.encode(account.seed),
        name: account.name === id ? '' : account.name ?? '',
        createdAt: account.createTime,
      }
      await yieldCryptoTurn()
    }
    saveKeys(this.secrets, keys)
  }

  /**
   * Bridge Me's Keychain edits into the encrypted state, retaining delegations and extras.
   *
   * An identity is deleted (tombstoned, which deletes it on every device) only when Me left a removal
   * marker for it. A key that is merely absent from the Keychain map is NOT a deletion: the map is a
   * copy written after the vault state, so it is behind whenever publishing was interrupted, and treating
   * that as "the person removed these" once tombstoned a whole remote vault.
   */
  async reconcile(now: number, removeMissing = true): Promise<boolean> {
    if (this.locked || !this.dek) return false
    const keys = loadKeys(this.secrets)
    const removed = new Set(loadRemovedKeys(this.secrets))
    const remaining = {...keys}
    let changed = false
    let unpublished = false
    const accounts = []
    for (const account of this.state.accounts) {
      const id = accountIdFromSeed(account.seed)
      const key = keys[id]
      if (!key && removeMissing && removed.has(id)) {
        this.state.deletedAccounts = {
          ...this.state.deletedAccounts,
          [id]: Math.max(now, account.createTime, this.state.deletedAccounts?.[id] ?? 0),
        }
        this.unconfirm(id)
        changed = this.uncommitted = true
      } else {
        if (!key && !removed.has(id)) unpublished = true
        if (key && (account.name ?? '') !== (key.name || id)) {
          account.name = key.name || id
          changed = this.uncommitted = true
        }
        accounts.push(account)
      }
      delete remaining[id]
      await yieldCryptoTurn()
    }
    for (const [id, key] of Object.entries(remaining)) {
      const seed = b64std.decode(key.privateKeyB64)
      if (seed.length !== 32 || accountIdFromSeed(seed) !== id)
        throw new Error('Identity key does not match its account.')
      accounts.push({seed, name: key.name || id, createTime: key.createdAt, delegations: []})
      delete this.state.deletedAccounts?.[id]
      this.unconfirm(id)
      changed = this.uncommitted = true
      await yieldCryptoTurn()
    }
    if (changed) {
      this.state.accounts = accounts
      if (this.envelope!.remote) this.envelope!.remote.localVersion++
      await this.persist()
    }
    // Markers are dropped only after the tombstones are on disk (an earlier failed write leaves them in memory only);
    // a marker for an account the vault does not hold is spent.
    if (removeMissing && !this.uncommitted) clearRemovedKeys(this.secrets, [...removed])
    // Identities the vault holds but the Keychain map lacks were never published (or publishing was cut short): publish them.
    if (unpublished) await this.publishKeys()
    return changed
  }

  // Me's sources can edit their shared Keychain item while a network request is in flight.
  // Replay only those edits, so publishing remote keys never overwrites a newer local action.
  private async rebaseKeys(before: KeyMap, now: number): Promise<void> {
    const after = loadKeys(this.secrets)
    const removed = new Set(loadRemovedKeys(this.secrets))
    let changed = false
    for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (JSON.stringify(before[id]) === JSON.stringify(after[id])) continue
      const index = this.state.accounts.findIndex((a) => accountIdFromSeed(a.seed) === id)
      const key = after[id]
      // Gone without a removal marker means the map was rewritten, not that a person removed the identity.
      if (!key && !removed.has(id)) continue
      if (!key) {
        const gone = index >= 0 ? this.state.accounts.splice(index, 1)[0] : undefined
        this.state.deletedAccounts = {
          ...this.state.deletedAccounts,
          [id]: Math.max(now, gone?.createTime ?? 0, this.state.deletedAccounts?.[id] ?? 0),
        }
      } else {
        const seed = b64std.decode(key.privateKeyB64)
        if (seed.length !== 32 || accountIdFromSeed(seed) !== id)
          throw new Error('Identity key does not match its account.')
        if (index >= 0) this.state.accounts[index]!.name = key.name || id
        else this.state.accounts.push({seed, name: key.name || id, createTime: key.createdAt, delegations: []})
        delete this.state.deletedAccounts?.[id]
      }
      this.unconfirm(id)
      changed = this.uncommitted = true
      await yieldCryptoTurn()
    }
    if (changed && this.envelope?.remote) this.envelope.remote.localVersion++
  }

  /** Only presentation metadata for the requested identity, from the last local vault snapshot. */
  async connectedSpaces(uid: string, now: number) {
    await this.load(now)
    if (this.locked || !this.dek) throw new Error('The vault is unavailable.')
    if (loadRemovedKeys(this.secrets).includes(uid)) return []
    return projectConnectedSpaces(this.state, uid)
  }

  /** Read status without applying Me edits; the queued Contract action supplies their event time. */
  async inspect(now: number): Promise<VaultStatus> {
    try {
      await this.load(now)
    } catch {
      /* error retained for Retry */
    }
    return this.status()
  }

  /** Refresh status and immediately sync local edits when connected. */
  async read(now: number): Promise<VaultStatus> {
    try {
      await this.load(now)
      if (await this.reconcile(now)) await this.sync(now)
    } catch {
      /* error retained for Retry */
    }
    return this.status()
  }

  /** Mint a fresh, memory-only link. */
  async start(url: string, site: string, now: number): Promise<VaultStatus> {
    try {
      await this.load(now)
      if (this.locked) throw new Error('Unlock the vault first.')
      if (this.envelope?.remote) throw new Error('Switch to local before connecting another vault.')
      this.pending?.tokenBytes.fill(0)
      this.generation++
      this.pending = mintPendingConnection(url, now, site)
      this.connectError = ''
      this.warning = ''
      this.failures = 0
    } catch (e) {
      this.connectError = message(e)
    }
    return this.status()
  }

  /** Poll once. The root Contract task owns the two-second cadence. */
  async poll(now: number): Promise<VaultStatus> {
    const pending = this.pending
    const generation = this.generation
    if (!pending) return this.status()
    if (now >= pending.expireTime) {
      pending.tokenBytes.fill(0)
      this.pending = null
      this.connectError = 'connection token expired'
      return this.status()
    }
    if (!pending.encryptedPayload) {
      try {
        const mailbox = await getVaultConnect(pending.vaultUrl, pending.connectId)
        if (generation !== this.generation) return this.status()
        this.failures = 0
        this.warning = ''
        if (!mailbox.found || !mailbox.payload) return this.status()
        pending.encryptedPayload = mailbox.payload
      } catch (e) {
        if (generation !== this.generation) return this.status()
        this.failures++
        if (this.failures >= 3)
          this.warning = `Cannot reach the vault server (${this.failures} failed checks: ${message(
            e,
          )}). If using a browser, the vault server must allow cross-origin requests.`
        return this.status()
      }
    }
    if (generation !== this.generation) return this.status()
    try {
      const payload = await decodeConnectPayload(pending.encryptedPayload, pending.tokenBytes)
      const url = normalizeVaultOriginURL(payload.vaultUrl)
      if (url !== pending.vaultUrl) throw new Error(`Vault URL mismatch: expected ${pending.vaultUrl}, got ${url}`)
      await this.reconcile(now)
      await this.commitBeforeSend()
      const secret = b64url.decode(payload.secret)
      const beforeKeys = loadKeys(this.secrets)
      const result = await finishConnection({
        ...payload,
        vaultUrl: url,
        secret,
        now,
        getLocalSnapshot: () => ({state: this.state, localVersion: this.envelope?.remote?.localVersion ?? 0}),
      })
      if (generation !== this.generation) return this.status()
      this.keep(`${url}|${payload.userId}|${payload.credentialId}`, secret)
      this.state = result.state
      this.dek = result.dek
      this.envelope!.remote = createRemoteSyncState({
        ...payload,
        vaultUrl: url,
        remoteVersion: result.remoteVersion,
        localVersion: result.syncedLocalVersion,
        syncedLocalVersion: result.syncedLocalVersion,
        lastSyncTime: result.lastSyncTime,
      })
      this.envelope!.credentials = result.credentials
      // The connection exchanged the merged state with the server: it holds exactly these identities.
      this.confirm(result.state)
      await this.rebaseKeys(beforeKeys, now)
      await this.persist()
      await this.publishKeys()
      this.pending = null
      this.connectError = ''
      this.warning = ''
    } catch (e) {
      if (generation !== this.generation) return this.status()
      if (retryableConnectionError(e)) {
        // Say what interrupted it: a retry that keeps failing the same way is otherwise undiagnosable on a phone.
        this.failures++
        const detail = e instanceof VaultApiError ? `HTTP ${e.status}: ${message(e)}` : message(e)
        this.warning = `Connection interrupted (attempt ${this.failures}: ${detail}). Retrying with your browser approval…`
      } else {
        this.pending = null
        this.connectError = message(e)
      }
    } finally {
      if (this.pending !== pending) {
        pending.tokenBytes.fill(0)
        delete pending.encryptedPayload
      }
    }
    return this.status()
  }

  /** Sync with optimistic concurrency and at most three fetch/merge/write attempts. */
  async sync(now: number): Promise<VaultStatus> {
    const remote = this.envelope?.remote
    if (!remote || this.locked) return this.status()
    try {
      await this.reconcile(now)
      await this.commitBeforeSend()
      const beforeKeys = loadKeys(this.secrets)
      let candidate = this.state
      let synced: State | null = null
      await runRemoteSync(
        {
          loadSyncContext: async () => ({
            ...remote,
            secret: this.secret(this.remoteKey()),
            wrappedDEK:
              this.envelope!.credentials.find((c) => c.kind === 'secret' && c.credentialId === remote.credentialId)
                ?.wrappedDEK ?? '',
          }),
          getLocalSnapshot: () => ({state: candidate, localVersion: remote.localVersion}),
          applyMergedState: async (state) => {
            candidate = state
          },
          recordSyncSuccess: async (result) => {
            this.dek = result.dek
            // The server accepted (or already held) the merged state: confirm exactly its identities.
            synced = candidate
            Object.assign(remote, {
              remoteVersion: result.remoteVersion,
              syncedLocalVersion: result.syncedLocalVersion,
              lastSyncTime: result.lastSyncTime,
              lastSyncError: '',
            })
            this.envelope!.credentials = result.credentials
          },
        },
        now,
      )
      this.state = candidate
      if (synced) this.confirm(synced)
      await this.rebaseKeys(beforeKeys, now)
      await this.persist()
      await this.publishKeys()
    } catch (e) {
      remote.lastSyncError = message(e)
      remote.lastSyncTime = Math.floor(now / 1000)
      await this.persist()
    }
    return this.status()
  }

  /** Cancel invalidates the in-memory token; no secret is persisted. */
  cancel(): VaultStatus {
    this.generation++
    this.pending?.tokenBytes.fill(0)
    this.pending = null
    this.warning = ''
    this.connectError = ''
    return this.status()
  }

  /** Disconnect without a server call; optionally clear this device after confirmation. */
  async disconnect(clear: boolean): Promise<VaultStatus> {
    if (this.locked) throw new Error('Unlock the vault first.')
    this.cancel()
    if (clear) {
      this.state = createEmpty()
      this.dek = randomBytes(64)
    }
    this.envelope!.remote = null
    this.envelope!.credentials = []
    // Nothing of the remote (URL, user, which Seed IDs it held) stays on this device.
    this.confirmed = null
    await this.dropLegacyConfirmed()
    const local = this.bundle().local ?? b64std.encode(randomBytes(32))
    this.secrets.set(VAULT_SECRET, JSON.stringify({local}))
    await this.persist()
    await this.publishKeys()
    return this.status()
  }

  /** Remove the in-memory key and Me's signing cache until explicitly reopened. */
  async lock(now: number): Promise<VaultStatus> {
    await this.reconcile(now)
    await this.persist()
    this.cancel()
    this.dek?.fill(0)
    this.dek = null
    this.state = createEmpty()
    this.locked = true
    saveKeys(this.secrets, {})
    return this.status()
  }

  /** Reopen with the Keychain wrapping key; no password is used by this vault format. */
  async unlock(now: number): Promise<VaultStatus> {
    this.loaded = false
    this.locked = false
    return this.read(now)
  }

  /** Snapshot safe for the Contract view. */
  status(): VaultStatus {
    const r = this.envelope?.remote
    return {
      mode: r ? 'Remote' : 'Local',
      locked: this.locked,
      error: this.error,
      connection: this.pending ? 'pending' : r ? 'connected' : 'disconnected',
      url: r?.vaultUrl ?? '',
      connectUrl: this.pending?.connectUrl ?? '',
      expiresAt: this.pending?.expireTime ?? 0,
      pollWarning: this.warning,
      connectError: this.connectError,
      syncError: r?.lastSyncError ?? '',
      localVersion: r?.localVersion ?? 0,
      remoteVersion: r?.remoteVersion ?? 0,
      syncedVersion: r?.syncedLocalVersion ?? 0,
      lastSync: r?.lastSyncTime
        ? new Intl.DateTimeFormat('en', {dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC'}).format(
            r.lastSyncTime * 1000,
          ) + ' UTC'
        : 'Never',
      ids: this.state.accounts.map((a) => accountIdFromSeed(a.seed)),
      syncedIds:
        this.confirmedNow()
          ? this.state.accounts.map((a) => accountIdFromSeed(a.seed)).filter((id) => this.confirmed!.ids.includes(id))
          : [],
    }
  }
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** Only transport failures may reuse approval; authentication and cryptographic refusals fail closed. */
function retryableConnectionError(error: unknown): boolean {
  if (error instanceof VaultApiError) return error.status === 408 || error.status === 429 || error.status >= 500
  return error instanceof VaultTransportError
}
