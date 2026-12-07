import {sha256} from '@noble/hashes/sha2.js'
import {bytesToHex} from '@noble/hashes/utils.js'
import {CID} from 'multiformats/cid'
import type {Args, Result, Sources, Store} from '../../app.contract.d.ts'
import {signerFor} from '../identity'
import {
  isMissingPublic,
  loadDeclarations,
  parseConfigValue,
  type ConfigField,
  type ConfigScalar,
  type Declarations,
} from './declarations'
import {getPrivateKeys, publishPublic, runtimeDestination, saveFailureMessage, trustedSettingsServer, updatePrivate} from './transport'

import {blankHosting, hostingTransport, inspectHosting, rememberHostingServer, type HostingTransport} from './hosting'

const LOAD_ERROR = 'Could not verify the published settings host.'
const DECLARATION_ERROR = 'Could not verify the declarations for this section.'
const UNSUPPORTED = 'These declarations cannot be edited on this device.'
const STATUS_ERROR = 'Could not verify the private settings on this server.'
const CHANGED = 'Settings changed. Reload before saving.'
const BUSY = 'A settings save is already in progress.'
const NOT_EDITABLE = 'This section cannot be edited until settings are verified.'
const INVALID = 'Enter a value matching the declared type.'
const UNCONFIRMED = 'Could not confirm the save. Checking saved settings; your entries are still here.'

function namedInvalid(declarations: Declarations, destination: string): boolean {
  const m = declarations.document.metadata as Record<string, unknown>
  return !destination && !!(m.appEnvironmentUrl || m.agentServerUrl)
}

function missingPublic(declarations: Declarations): boolean {
  return declarations.publicFields.some((field) => field.required && isMissingPublic(field, declarations.document.metadata.publicConfig))
}

export type SettingsDependencies = {
  loadDeclarations: typeof loadDeclarations
  hasOwnerKey: (store: Store, account: string) => boolean
  runtimeDestination: typeof runtimeDestination
  getPrivateKeys: typeof getPrivateKeys
  publishPublic: typeof publishPublic
  updatePrivate: typeof updatePrivate
  hosting?: HostingTransport
}

type SettingsPage = Result<'settingsLoad'>
type SettingsReply = Result<'settingsSave'>
type Section = 'public' | 'private'
type Scope = {visit: string; server: string; hostId: string; account: string; epoch: number; configured: string}
type Binding = {
  key: string
  owner: boolean
  destination: string
  fields: Record<Section, ReadonlyMap<string, ConfigField>>
  errors: Record<Section, string>
}
type Snapshot = {
  token: string
  binding: Binding
  // Keep what this token's public edits could have been based on. Refreshes do not silently
  // rebase drafts. Only a confirmed publish advances the keys it actually wrote.
  publicBaseline: ReadonlyMap<string, ConfigScalar>
  privateVerified: boolean
}
type Visit = {scope: Scope; loading: boolean; snapshot?: Snapshot; flight?: object; hosting?: SettingsPage["hosting"]}

const own = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key)
const sameVisit = (a: Scope, b: Scope) =>
  a.visit === b.visit && a.server === b.server && a.hostId === b.hostId && a.account === b.account && a.configured === b.configured

function blank({visit, server, hostId, account}: Scope, error = ''): SettingsPage {
  return {
    visit,
    server,
    hostId,
    account,
    error,
    kind: '',
    token: '',
    destination: '',
    canEdit: false,
    canSecret: false,
    publicError: '',
    privateError: '',
    statusError: '',
    publicFields: [],
    privateFields: [],
    hosting: blankHosting(),
  }
}

function docGeneration(document: Declarations['document']) {
  const {genesis, generationInfo} = document
  const cid = CID.parse(genesis)
  if (cid.version !== 1 || cid.code !== 0x71 || cid.toString() !== genesis) throw new Error(LOAD_ERROR)
  if (generationInfo?.genesis !== undefined && generationInfo.genesis !== genesis) throw new Error(LOAD_ERROR)
  const raw = generationInfo?.generation
  if (typeof raw !== 'bigint' && typeof raw !== 'number' && !(typeof raw === 'string' && /^\d{1,16}$/.test(raw)))
    throw new Error(LOAD_ERROR)
  const generation = Number(raw)
  if (!Number.isSafeInteger(generation) || generation < 0) throw new Error(LOAD_ERROR)
  return [genesis, generation]
}

function fieldMap(fields: ConfigField[]) {
  return new Map(
    fields.map(({name, description, provenance, required, type, format}) => [
      name,
      {name, description, provenance, required, type, format},
    ]),
  )
}

function declarationError(message: string) {
  return message === UNSUPPORTED ? UNSUPPORTED : message ? DECLARATION_ERROR : ''
}
function fieldKey(fields: ReadonlyMap<string, ConfigField>) {
  return [...fields.keys()].sort().map((name) => {
    const f = fields.get(name)!
    return [name, f.description, f.provenance, f.required, f.type, f.format ?? '']
  })
}

function publicValues(declarations: Declarations, binding: Binding) {
  const config = declarations.document.metadata.publicConfig
  return new Map<string, ConfigScalar>(
    [...binding.fields.public.keys()].map((name) => [
      name,
      config && own(config, name) ? (config[name] ?? null) : null,
    ]),
  )
}

function editPatch(section: Section, edits: Args<'settingsSave'>[3], fields: ReadonlyMap<string, ConfigField>) {
  const patch = new Map<string, ConfigScalar>(),
    seen = new Set<string>()
  if (!Array.isArray(edits) || edits.length === 0 || edits.length > 128) throw new Error(INVALID)
  let size = 0
  for (const edit of edits) {
    const name = edit?.name,
      text = edit?.text
    const f = typeof name === 'string' ? fields.get(name) : undefined
    if (
      !f ||
      typeof text !== 'string' ||
      seen.has(name) ||
      (section === 'public' && (name.includes('.') || name.startsWith('$')))
    )
      throw new Error(INVALID)
    seen.add(name)
    if (section === 'private' && text === '') continue // blank leaves the server's value alone
    if ((size += name.length + text.length) > 64 * 1024) throw new Error(INVALID)
    patch.set(name, parseConfigValue(f, text))
  }
  if (patch.size === 0) throw new Error(INVALID)
  return patch
}

/** One live visit per Exact data-module instance. Settings state here contains no secret drafts. */
export function createSettingsSources(deps: SettingsDependencies): Pick<Sources, 'settingsLoad' | 'settingsSave' | 'settingsHosting'> {
  let active: Visit | undefined
  let tokenSerial = 0

  function bind(scope: Scope, declarations: Declarations, store: Store): Binding {
    const {kind, document} = declarations
    if (kind !== 'app' && kind !== 'agent') throw new Error(LOAD_ERROR)
    const generation = docGeneration(document)
    // Only the space owner with the real local key can write; listed authors aren't authority.
    const owner = trustedSettingsServer(scope.server, scope.configured) && !!scope.account &&
      document.account === scope.account && deps.hasOwnerKey(store, scope.account)
    const destination = deps.runtimeDestination(kind, document)
    const errors = {
      public: declarationError(declarations.publicError),
      private: declarationError(declarations.privateError),
    }
    const fields = {
      public: fieldMap(errors.public ? [] : declarations.publicFields),
      private: fieldMap(errors.private ? [] : declarations.privateFields),
    }
    return {
      owner,
      destination,
      errors,
      fields,
      // Version heads and current values can change independently of the scope. Epoch fences
      // calls, not drafts: a check-again of this visit can legitimately keep the same token.
      key: JSON.stringify([
        kind,
        document.account,
        document.path,
        generation,
        document.visibility ?? null,
        owner,
        destination,
        errors.public,
        errors.private,
        fieldKey(fields.public),
        fieldKey(fields.private),
      ]),
    }
  }

  async function settingsLoad(
    [visit, server, hostId, account, epoch, now, configured]: Args<'settingsLoad'>,
    store: Store,
  ): Promise<SettingsPage> {
    const scope: Scope = {visit, server, hostId, account, epoch, configured}
    const previous = active && sameVisit(active.scope, scope) ? active.snapshot : undefined
    // Replace the operation identity before any await, including on close or recheck. A
    // candidate is retained across overlapping same-scope reads, but is never usable while loading.
    const entry: Visit = {scope, loading: true, snapshot: previous}
    active = visit ? entry : undefined
    if (!visit) return blank(scope)
    const isCurrent = () => active === entry
    try {
      if (!server || !hostId || !Number.isSafeInteger(epoch) || !Number.isFinite(now)) throw new Error(LOAD_ERROR)
      const declarations = await deps.loadDeclarations(server, hostId)
      if (!isCurrent()) return blank(scope)
      const binding = bind(scope, declarations, store)
      const prior = previous?.binding.key === binding.key ? previous : undefined
      const values = publicValues(declarations, binding)
      const canCheckPrivate =
        binding.owner && !(declarations.kind === "app" && deps.hosting) && !!binding.destination && !binding.errors.private && binding.fields.private.size > 0
      let confirmedKeys: Set<string> | undefined
      let statusError = trustedSettingsServer(server, configured) ? '' : 'Read only: open this document on your configured Seed server to edit settings.'
      if (canCheckPrivate) {
        try {
          confirmedKeys = new Set(
            await deps.getPrivateKeys({store, account, hostId, now, destination: binding.destination, isCurrent}),
          )
        } catch {
          statusError = STATUS_ERROR
        }
        if (!isCurrent()) return blank(scope)
        if (!deps.hasOwnerKey(store, account)) throw new Error(LOAD_ERROR)
      }
      const hosting = declarations.kind === 'app' && deps.hosting && binding.owner
        ? await inspectHosting(deps.hosting, {store, account, hostId, now, isCurrent}, server,
            binding.destination, namedInvalid(declarations, binding.destination))
        : blankHosting()
      if (!isCurrent()) return blank(scope)
      hosting.keys = hosting.keys.filter((name) => binding.fields.private.has(name))
      if (hosting.state === 'running') confirmedKeys = new Set(hosting.keys)
      const privateVerified = canCheckPrivate && (confirmedKeys !== undefined || prior?.privateVerified === true)
      // Both sections failing to resolve is not a live load. Show the section notices without
      // leaving a usable token (or restoring its candidate on a later retry).
      const token =
        binding.errors.public && binding.errors.private
          ? ''
          : (prior?.token ??
            bytesToHex(sha256(new TextEncoder().encode(JSON.stringify([++tokenSerial, scope, now, binding.key])))))
      const page: SettingsPage = {
        ...blank(scope),
        token,
        kind: declarations.kind,
        destination: binding.destination,
        statusError: hosting.state ? "" : statusError,
        hosting,
        canEdit: binding.owner && !binding.errors.public,
        // If a still-bound visit had verified status, keep its draft on a transient check failure.
        // Don't reuse the old badges; every private write still verifies a live run at the transport.
        canSecret: privateVerified,
        publicError: binding.errors.public,
        privateError: binding.errors.private,
        publicFields: [...binding.fields.public.values()].map(({name, description, provenance, required, type}) => ({
          name,
          description,
          provenance,
          required,
          type,
          value: String(values.get(name) ?? ''),
          missing: isMissingPublic(
            {name, description, provenance, required, type},
            declarations.document.metadata.publicConfig,
          ),
          isSet: false,
        })),
        privateFields: [...binding.fields.private.values()].map(({name, description, provenance, required, type}) => ({
          name,
          description,
          provenance,
          required,
          type,
          value: '',
          missing: confirmedKeys !== undefined && required && !confirmedKeys.has(name),
          isSet: confirmedKeys?.has(name) ?? false,
        })),
      }
      entry.hosting = hosting
      entry.snapshot = token
        ? {token, binding, publicBaseline: prior?.publicBaseline ?? values, privateVerified}
        : undefined
      entry.loading = false
      return page
    } catch {
      if (!isCurrent()) return blank(scope)
      active = undefined
      return blank(scope, LOAD_ERROR)
    }
  }

  async function settingsSave(
    [visit, token, selected, edits, now]: Args<'settingsSave'>,
    store: Store,
  ): Promise<SettingsReply> {
    const entry = active
    const snapshot = entry?.loading ? undefined : entry?.snapshot
    const section = selected === 'public' || selected === 'private' ? selected : ''
    const forVisit = entry?.scope.visit === visit
    const ownsToken = forVisit && !!snapshot && snapshot.token === token
    const refuse = (error: string, reload = false, stale = false): SettingsReply => ({
      visit: forVisit ? visit : '',
      token: ownsToken ? snapshot!.token : '',
      section,
      ok: false,
      error,
      reload,
      stale,
    })
    const changed = () => refuse(CHANGED, true, true)
    if (!entry || !snapshot || !ownsToken) return changed()
    if (entry.flight) return refuse(BUSY)
    if (!section || !Number.isFinite(now)) return refuse(INVALID)
    const {binding} = snapshot
    if (!binding.owner || binding.errors[section] || (section === 'private' && !snapshot.privateVerified))
      return refuse(NOT_EDITABLE)
    let patch: Map<string, ConfigScalar>
    try {
      // Snapshot only the submitted edit list before awaiting. Never retain private patch data in
      // the visit, page, reply, storage, or exception. Its only outgoing use is the private transport.
      patch = editPatch(section, edits, binding.fields[section])
    } catch {
      return refuse(INVALID)
    }

    const flight = {}
    entry.flight = flight
    const isCurrent = () => active === entry && entry.snapshot === snapshot && entry.flight === flight
    const invalidate = () => {
      if (isCurrent()) active = undefined
      return changed()
    }
    const {account, hostId, server} = entry.scope
    let writing = false
    try {
      const latest = await deps.loadDeclarations(server, hostId)
      if (!isCurrent()) return changed()
      let fresh: Binding
      try {
        fresh = bind(entry.scope, latest, store)
      } catch {
        return invalidate()
      }
      if (fresh.key !== binding.key) return invalidate()
      if (section === 'public') {
        const values = publicValues(latest, fresh)
        if ([...patch.keys()].some((name) => values.get(name) !== snapshot.publicBaseline.get(name)))
          return invalidate()
        writing = true
        await deps.publishPublic({
          store,
          account,
          hostId,
          server,
          now,
          document: latest.document,
          patch: Object.fromEntries(patch),
          isCurrent,
        })
        if (!isCurrent()) return changed()
        snapshot.publicBaseline = new Map([...snapshot.publicBaseline, ...patch])
      } else {
        writing = true
        // The transport verifies the current run before sending a patch, independently of load
        // status, and verifies the reply. Neither its keys nor its exceptions go in this reply.
        await deps.updatePrivate({
          store,
          account,
          hostId,
          destination: fresh.destination,
          now,
          patch: Object.fromEntries(patch),
          isCurrent,
        })
        if (!isCurrent()) return changed()
      }
      return {visit, token: snapshot.token, section, ok: true, error: '', reload: true, stale: false}
    } catch (error) {
      if (!isCurrent()) return changed()
      return writing ? refuse(saveFailureMessage(error, UNCONFIRMED), true) : refuse(LOAD_ERROR)
    } finally {
      patch.clear()
      // This releases only this visit's flight, never a newer one. The patch has no cache.
      if (entry.flight === flight) entry.flight = undefined
    }
  }

  async function settingsHosting(
    [visit, token, verb, rawServer, edits, now]: Args<'settingsHosting'>, store: Store,
  ): Promise<Result<'settingsHosting'>> {
    const entry = active
    const snapshot = entry?.snapshot
    const hosting = entry?.hosting
    const transport = deps.hosting
    const refuse = (error: string, reload = false, stale = false) => ({visit, token, section: verb, ok: false, error, reload, stale})
    if (!entry || entry.loading || entry.scope.visit !== visit || snapshot?.token !== token || !hosting?.state || !transport)
      return refuse(CHANGED, true, true)
    if (entry.flight) return refuse(BUSY)
    if (!['remember', 'forget', 'start', 'stop', 'private'].includes(verb) || !Number.isFinite(now)) return refuse(INVALID)
    const destination = transport.normalizeHostingServer(rawServer)
    if (!destination) return refuse('Enter a valid server hostname or HTTPS address.')
    const known = hosting.servers.find((item) => item.server === destination)
    const {server, account, hostId} = entry.scope
    const flight = {}
    entry.flight = flight
    const isCurrent = () => active === entry && entry.snapshot === snapshot && entry.flight === flight
    const input = {store, account, hostId, now, destination, isCurrent}
    const done = () => ({visit, token, section: verb, ok: true, error: '', reload: true, stale: false})
    const changed = () => refuse(CHANGED, true, true)
    const patch = (fields: Binding['fields']['private']) => edits.length ? editPatch('private', edits, fields) : new Map<string, ConfigScalar>()
    try {
      const latest = await deps.loadDeclarations(server, hostId)
      if (!isCurrent()) return changed()
      const fresh = bind(entry.scope, latest, store)
      if (latest.kind !== 'app' || !fresh.owner || fresh.key !== snapshot.binding.key) return changed()
      if (verb === 'remember' || verb === 'forget') {
        if (verb === 'forget' && !known?.forgettable) return refuse('This server cannot be forgotten.')
        rememberHostingServer(store, transport.normalizeHostingServer, destination, verb === 'forget')
        return done()
      }
      const advertised = fresh.destination ? '' : await transport.advertisedHostingServer(server, account)
      const current = fresh.destination || advertised
      if (!isCurrent() || current !== hosting.destination || namedInvalid(latest, fresh.destination)) return changed()
      if (verb !== 'start' && (destination !== current || hosting.state !== 'running')) return changed()
      const check = await transport.checkHosting(input)
      if (!isCurrent()) return changed()
      if (!check.allowed) return refuse(check.reason || 'This server will not run this app.', true)
      if (verb === 'stop') {
        if (check.running) await transport.stopHosting(input)
      } else if (verb === 'private') {
        if (!check.running || fresh.errors.private) return changed()
        const values = patch(fresh.fields.private)
        if (!values.size) return refuse(INVALID)
        await transport.updateAppHosting({...input, patch: Object.fromEntries(values)})
      } else {
        if (!known?.allowed || known.state !== 'ready' || hosting.state !== 'stopped') return changed()
        if (check.running) return destination === current ? done() : changed()
        if (fresh.errors.public || fresh.errors.private || missingPublic(latest))
          return refuse('Fill in the required published public config and check the declarations first.', true)
        const values = patch(fresh.fields.private)
        if ([...fresh.fields.private.values()].some((field) => field.required && !values.has(field.name)))
          return refuse('Fill in each required private value.')
        if (destination !== fresh.destination) {
          if (current && current !== destination) {
            const existing = await transport.checkHosting({...input, destination: current})
            if (!isCurrent() || existing.running || !existing.allowed) return changed()
          }
          await transport.publishHostingServer({...input, server, document: latest.document})
          if (!isCurrent()) return changed()
          const confirmed = await deps.loadDeclarations(server, hostId)
          const bound = bind(entry.scope, confirmed, store)
          if (!isCurrent() || confirmed.kind !== 'app' || !bound.owner || bound.destination !== destination ||
              JSON.stringify(docGeneration(confirmed.document)) !== JSON.stringify(docGeneration(latest.document)) ||
              bound.errors.public || bound.errors.private || missingPublic(confirmed) ||
              JSON.stringify(fieldKey(fresh.fields.private)) !== JSON.stringify(fieldKey(bound.fields.private))) return changed()
        }
        await transport.startHosting({...input, patch: Object.fromEntries(values)})
      }
      return isCurrent() ? done() : changed()
    } catch (error) {
      return isCurrent() ? refuse(saveFailureMessage(error, 'Could not confirm the hosting action. Check the server before trying again.'), true) : changed()
    } finally {
      if (entry.flight === flight) entry.flight = undefined
    }
  }

  return {settingsLoad, settingsSave, settingsHosting}
}

export const sources = createSettingsSources({
  loadDeclarations,
  hasOwnerKey: (store, account) => signerFor(store, account) !== null,
  runtimeDestination,
  getPrivateKeys,
  publishPublic,
  updatePrivate,
  hosting: hostingTransport,
})
