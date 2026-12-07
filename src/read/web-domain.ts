import {z} from 'zod/v3'
import {encode as cborEncode} from '../crypto/cbor'
import {createProfilePublishBlobs, principalFromEd25519, yieldCryptoTurn} from '../crypto'
import {signerFor, type SecretStore} from '../identity'
import {previousProfile} from '../profile/load'
import {api} from './client'
import {hostingClient, HostingError, type HostedSite} from './hosting'
import {registerHostingSite, HostingRegistrationError} from './hosting-registration'

export const WEB_DOMAIN_SECRET = 'seed-web-domain'
export const WEB_DOMAIN_HOSTING_ORIGIN = 'https://host.seed.hyper.media'

const mode = z.enum(['', 'free', 'custom'])
const domainStatus = z.enum(['waiting-dns', 'initializing', 'error'])
const nonempty = z.string().min(1)
const base = z.object({from: z.string(), genesis: nonempty, generation: z.number().int().nonnegative()})
const prepared = z.object({baseVersion: nonempty, time: z.number().int()})
const pendingSchema = z.discriminatedUnion('kind', [
  base.extend({kind: z.literal('create'), email: nonempty, target: nonempty, setupUrl: nonempty.optional()}),
  base.extend({
    kind: z.literal('domain'),
    email: nonempty,
    siteId: nonempty,
    dnsTarget: nonempty,
    hostname: nonempty,
    domainId: nonempty.optional(),
    status: domainStatus,
  }),
  base.extend({
    kind: z.literal('rename'),
    email: nonempty,
    siteId: nonempty,
    oldName: nonempty,
    newName: nonempty,
    oldUrl: nonempty,
  }),
  base.extend({kind: z.literal('transfer'), email: nonempty, siteId: nonempty}),
  base.extend({kind: z.literal('publish'), target: z.string(), prepared: prepared.optional()}),
])
const recordSchema = z.object({
  mode,
  signingIn: z.boolean().optional(),
  session: z.object({email: nonempty, token: nonempty}).optional(),
  challenge: z
    .object({
      status: z.literal('code-sent'),
      email: nonempty,
      binding: nonempty,
      expireTime: z.number(),
      resendAllowedTime: z.number(),
    })
    .optional(),
  pending: pendingSchema.optional(),
})
type Saved = z.infer<typeof recordSchema>
type Pending = z.infer<typeof pendingSchema>
type Base = z.infer<typeof base>
type Info = Awaited<ReturnType<ReturnType<typeof hostingClient>['info']>>
type Route = readonly [server: string, uid: string, current: string]
type Command = readonly [...Route, action: string, input: string, nowMs: number]

export type WebDomainRecord = {
  server: string
  uid: string
  current: string
  address: string
  canEdit: boolean
  error: string
  step: 'view' | 'email' | 'verify' | 'subdomain' | 'hostname' | 'pending' | 'manage'
  email: string
  hostDomain: string
  pendingHost: string
  dnsTarget: string
  canManage: boolean
  status: '' | 'registering' | 'publishing' | 'waiting-dns' | 'initializing' | 'active' | 'error' | 'transferred'
  mode: z.infer<typeof mode>
  canFree: boolean
}

// Public errors are deliberately authored here; never serialize a provider payload, request URL, or exception.
class DomainError extends Error {}
class HostingAuthError extends DomainError {}
function fail(message: string): never {
  throw new DomainError(message)
}
function origin(value: string, httpsOnly = true): string {
  try {
    const url = new URL(value)
    return url.href === `${url.origin}/` && (url.protocol === 'https:' || (!httpsOnly && url.protocol === 'http:'))
      ? url.origin
      : ''
  } catch {
    return ''
  }
}
const hostOf = (value: string) => (origin(value) ? new URL(value).hostname : '')
const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
function bareHost(value: string): string {
  const host = value.trim().toLowerCase()
  const parts = host.split('.')
  return host.length <= 253 &&
    parts.length > 1 &&
    parts.every((part) => label.test(part)) &&
    /[a-z]/.test(parts.at(-1)!) &&
    hostOf(`https://${host}`) === host
    ? host
    : ''
}
function emailAddress(input: string): string {
  const email = input.trim()
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('Enter a valid email address.')
  return email
}
const sameEmail = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const sameUrl = (a: string, b: string) => a === b || (!!origin(a, false) && origin(a, false) === origin(b, false))

// A single grant covers all routes. Read the map again on each synchronous write so another route's update is preserved.
function records(store: SecretStore): Record<string, unknown> {
  try {
    const raw = store.get(WEB_DOMAIN_SECRET)
    if (raw === null) return {}
    return z.record(z.string(), z.unknown()).parse(JSON.parse(raw))
  } catch {
    return fail('Web Domain storage could not be read.')
  }
}

// Serialize commands (and loads that reconcile) for a space inside this data module.
const running = new Map<string, Promise<WebDomainRecord>>()
function serialized(scope: string, run: () => Promise<WebDomainRecord>): Promise<WebDomainRecord> {
  const job = (running.get(scope)?.catch(() => undefined) ?? Promise.resolve()).then(run)
  running.set(scope, job)
  return job.finally(() => {
    if (running.get(scope) === job) running.delete(scope)
  })
}

export function domainLoad(route: Route, store: SecretStore): Promise<WebDomainRecord> {
  return openDomain(route, store)
}

export function domainRun(args: Command, store: SecretStore): Promise<WebDomainRecord> {
  return openDomain([args[0], args[1], args[2]], store, args[3], args[4], args[5])
}

function openDomain([server, uid, current]: Route, store: SecretStore, action = '', raw = '', nowMs = 0) {
  const gateway = origin(server, false)
  const scope = JSON.stringify([gateway, uid])
  return serialized(scope, async () => {
    const page: WebDomainRecord = {
      server,
      uid,
      current,
      address: '',
      canEdit: false,
      canManage: false,
      error: '',
      step: 'view',
      email: '',
      hostDomain: '',
      pendingHost: '',
      dnsTarget: '',
      status: '',
      mode: '',
      canFree: false,
    }
    let saved: Saved = {mode: ''}
    let info: Info | undefined
    let site: HostedSite | undefined
    let signer: ReturnType<typeof signerFor> = null
    let root:
      | {
          version: string
          genesis: string
          generationInfo: {generation: string | number}
          visibility?: string
          updateTime?: string
          metadata: {siteUrl?: string}
        }
      | undefined
    const input = raw.trim()
    const request: typeof fetch = ((url: RequestInfo | URL, init?: RequestInit) =>
      fetch(url, {...init, exactTimeout: 15000} as RequestInit)) as typeof fetch
    const host = hostingClient(WEB_DOMAIN_HOSTING_ORIGIN, request)

    function save(patch: Partial<Saved>) {
      const next = {...saved, ...patch}
      try {
        store.set(WEB_DOMAIN_SECRET, JSON.stringify({...records(store), [scope]: next}))
      } catch {
        fail('Web Domain changes could not be saved on this device.')
      }
      saved = next
    }

    async function readRoot() {
      const result = await api(gateway, 'Resource', {id: `hm://${uid}`})
      if (result?.type === 'not-found') {
        root = undefined
        page.canEdit = false
        page.address = ''
        if (signer) page.error = 'Publish a public space home before setting a web address.'
        return
      }
      const doc = result?.document
      if (
        result?.type !== 'document' ||
        doc?.account !== uid ||
        doc?.path !== '' ||
        typeof doc.version !== 'string' ||
        !doc.version ||
        !doc.metadata ||
        (doc.metadata.siteUrl != null && typeof doc.metadata.siteUrl !== 'string')
      ) {
        fail('The space home could not be confirmed.')
      }
      root = doc
      const address = doc.metadata.siteUrl ?? ''
      const visible = doc.visibility !== 'PRIVATE'
      page.address = visible && origin(address, false) ? address : ''
      page.canEdit = !!signer && visible
      if (!visible && signer) page.error = 'A public space is required to set a web address.'
    }

    function basis(): Base {
      if (!root || !page.canEdit) fail('Publish a public space home before setting a web address.')
      const generation = Number(root.generationInfo?.generation)
      if (!root.genesis || !Number.isSafeInteger(generation) || generation < 0)
        fail('The space history could not be confirmed.')
      return {from: root.metadata.siteUrl ?? '', genesis: root.genesis, generation}
    }

    function checkBasis(pending: Base, target?: string) {
      const latest = basis()
      if (
        latest.genesis !== pending.genesis ||
        latest.generation !== pending.generation ||
        (!sameUrl(latest.from, pending.from) && (target === undefined || !sameUrl(latest.from, target)))
      ) {
        fail('The space publication changed elsewhere. Review the current address before making another change.')
      }
    }

    function token(startedBy?: string): string {
      if (!saved.session || (startedBy && !sameEmail(saved.session.email, startedBy))) {
        fail('Sign in to the Seed Hosting account that started this setup.')
      }
      return saved.session.token
    }

    async function authenticated<T>(call: (token: string) => Promise<T>, startedBy?: string): Promise<T> {
      const value = token(startedBy)
      try {
        return await call(value)
      } catch (e) {
        if (e instanceof HostingError && e.status === 401) {
          site = undefined
          save({session: undefined, signingIn: true})
          throw new HostingAuthError('Your Seed Hosting session expired. Sign in again to continue.')
        }
        throw e
      }
    }

    async function ownedSites(startedBy?: string) {
      return (await authenticated((key) => host.sites(key), startedBy)).filter(
        (s) => s.activeConfig?.registeredAccountUid === uid && !!origin(s.url),
      )
    }

    async function findSite() {
      site = undefined
      if (!saved.session || !page.canEdit || !page.address) return
      const sites = await ownedSites()
      let matches = sites.filter((s) => sameUrl(s.url, page.address))
      if (!matches.length) {
        const hostname = hostOf(page.address)
        if (!hostname) return
        // Some hosting deployments omit customDomains from the sites response.
        matches = (
          await Promise.all(
            sites.map(async (s) => {
              const domains = s.customDomains.some((h) => bareHost(h) === hostname)
                ? s.customDomains.map((hostname) => ({hostname}))
                : await authenticated((key) => host.siteDomains(key, s.id))
              return domains.some((d) => bareHost(d.hostname) === hostname) ? s : undefined
            }),
          )
        ).filter((s): s is HostedSite => !!s)
      }
      if (matches.length === 1) site = matches[0]
    }

    async function requireSite() {
      await findSite()
      if (!site) return fail('Sign in to the Seed Hosting account that owns this published site.')
      return site
    }

    async function readInfo() {
      if (info) return info
      info = await host.info()
      page.hostDomain = bareHost(info.hostDomain ?? '')
      page.canFree = !info.serviceErrorMessage && !!page.hostDomain && (info.pricing?.free?.siteCount ?? 0) > 0
      if (info.serviceErrorMessage) fail('Seed Hosting is temporarily unavailable.')
      return info
    }

    function finishPublication() {
      save({pending: undefined, ...(saved.mode !== 'custom' ? {mode: ''} : {})})
      page.status = page.address ? 'active' : ''
    }

    async function publish(pending: Extract<Pending, {kind: 'publish'}>) {
      checkBasis(pending, pending.target)
      if (sameUrl(basis().from, pending.target)) {
        finishPublication()
        return
      }
      const previous = previousProfile(root, await api(gateway, 'ListChanges', {targetId: `hm://${uid}`}))
      const updateTime = root?.updateTime ? Date.parse(root.updateTime) : NaN
      const time =
        pending.prepared?.baseVersion === previous.version
          ? pending.prepared.time
          : Math.max(Math.round(nowMs), Number.isFinite(updateTime) ? updateTime + 1 : 1)
      if (!Number.isSafeInteger(time) || time <= 0) fail('The device time could not be confirmed. Try again.')
      // If the response is lost and the same head is still visible, regenerate the very same signed update on retry.
      if (pending.prepared?.baseVersion !== previous.version) {
        pending = {...pending, prepared: {time, baseVersion: previous.version}}
        save({pending})
      }
      await yieldCryptoTurn()
      const key = signerFor(store, uid)
      if (!key) fail('The space owner key is no longer on this device.')
      const update = await createProfilePublishBlobs(
        {account: uid, metadata: {siteUrl: pending.target}, timestampMs: time, previous},
        {principal: principalFromEd25519(key.publicKey), sign: async (bytes) => key.sign(bytes)},
      )
      let response: Response | undefined
      try {
        response = await request(`${gateway}/api/PublishBlobs`, {
          method: 'POST',
          redirect: 'error',
          credentials: 'omit',
          headers: {'Content-Type': 'application/cbor', Accept: 'application/json'},
          body: cborEncode({blobs: update.blobs}) as BodyInit,
        })
      } catch {
        // Transport can lose the response after an accepted write; Resource is authoritative.
      }
      await readRoot()
      checkBasis(pending, pending.target)
      if (!sameUrl(basis().from, pending.target)) {
        if (response && !response.ok) fail('The server did not accept the signed address update. Try again.')
        fail('The signed address has not been confirmed yet. Check again in a moment.')
      }
      finishPublication()
    }

    async function publishTarget(pending: Base, target: string, newMode: Saved['mode'] = '') {
      checkBasis(pending, target)
      const next = {
        kind: 'publish',
        from: pending.from,
        genesis: pending.genesis,
        generation: pending.generation,
        target,
      } as const
      save({pending: next, mode: newMode})
      await publish(next)
    }

    // Only definite rejections release intent. A timeout/5xx/malformed success might already have created a resource.
    async function create<T>(call: () => Promise<T>) {
      try {
        return await call()
      } catch (e) {
        if (
          e instanceof HostingAuthError ||
          (e instanceof HostingError && [400, 403, 404, 409, 422, 429].includes(e.status))
        ) {
          save({pending: undefined})
        }
        throw e
      }
    }

    async function resume() {
      const pending = saved.pending
      if (!pending) return
      switch (pending.kind) {
        case 'publish':
          return publish(pending)
        case 'create': {
          checkBasis(pending, pending.target)
          if (sameUrl(basis().from, pending.target)) {
            finishPublication()
            return
          }
          token(pending.email)
          if (pending.setupUrl) {
            await registerHostingSite(
              {
                setupUrl: pending.setupUrl,
                siteUrl: pending.target,
                gatewayUrl: gateway,
                accountUid: uid,
                version: root!.version,
              },
              request,
            )
          } else {
            const matches = (await ownedSites(pending.email)).filter((s) => sameUrl(s.url, pending.target))
            if (matches.length !== 1)
              fail('Site creation could not be confirmed. Check Seed Hosting before creating another site.')
            const found = await api(pending.target, 'DiscoveryStatus', {uid, path: '', v: root!.version})
            if (found?.state !== 'found' || found.version !== root!.version)
              fail('The hosted site has not synced the space yet. Try again.')
          }
          await readRoot()
          return publishTarget(pending, pending.target, saved.mode)
        }
        case 'domain': {
          const target = `https://${pending.hostname}`
          checkBasis(pending, target)
          if (sameUrl(basis().from, target)) {
            finishPublication()
            return
          }
          const owned = (await ownedSites(pending.email)).find((s) => s.id === pending.siteId)
          if (!owned || hostOf(owned.url) !== pending.dnsTarget)
            fail('The hosted site changed. Check the domain in Seed Hosting before continuing.')
          if (!pending.domainId)
            fail('Domain creation could not be confirmed. Check Seed Hosting before adding it again.')
          const result = await authenticated((key) => host.domainStatus(key, pending.domainId!), pending.email)
          if (result.status === 'Active') {
            const domains = await authenticated((key) => host.siteDomains(key, owned.id), pending.email)
            if (!domains.some((d) => bareHost(d.hostname) === pending.hostname))
              fail('This domain no longer belongs to the hosted site.')
            await readRoot()
            return publishTarget(pending, target)
          }
          const status =
            result.status === 'WaitingForDNS'
              ? 'waiting-dns'
              : result.status === 'Initializing'
                ? 'initializing'
                : 'error'
          if (status !== pending.status) save({pending: {...pending, status}})
          if (status === 'error')
            fail('Seed Hosting could not activate this domain. Check your DNS records and try again.')
          return
        }
        case 'rename': {
          const owned = (await ownedSites(pending.email)).find((s) => s.id === pending.siteId)
          if (!owned) fail('This hosted site no longer belongs to the signed-in account.')
          if (owned.name === pending.newName) return finishRename(pending, owned.url)
          if (owned.name !== pending.oldName || !sameUrl(owned.url, pending.oldUrl)) {
            fail('The hosted address changed again. Review it in Seed Hosting before retrying.')
          }
          checkBasis(pending)
          const result = await create(() =>
            authenticated(
              (key) => host.renameSite(key, pending.siteId, pending.newName, pending.oldName),
              pending.email,
            ),
          )
          if (result.id !== pending.siteId || result.name !== pending.newName)
            fail('The hosting rename was not confirmed. Check again.')
          return finishRename(pending, result.url)
        }
        case 'transfer':
          // No idempotency key or recipient query. Ownership loss by itself cannot confirm this transfer.
          fail('The transfer could not be confirmed. Check the site in Seed Hosting before trying another transfer.')
      }
    }

    async function finishRename(pending: Extract<Pending, {kind: 'rename'}>, url: string) {
      const target = origin(url)
      if (!target) fail('Seed Hosting did not return a valid new address.')
      await readRoot()
      if (!sameUrl(pending.from, pending.oldUrl)) {
        // A custom domain remains published when only the hosted subdomain changes.
        save({pending: undefined, mode: ''})
        return
      }
      return publishTarget(pending, target)
    }

    try {
      if (!gateway || !/^[a-zA-Z0-9]+$/.test(uid)) return page
      // Do not silently switch to another stored key when visiting that space as a reader.
      signer = current === uid ? signerFor(store, uid) : null
      await readRoot()
      if (!signer || !page.canEdit) {
        if (action && !page.error) page.error = 'The space owner key is required on this device.'
        return page
      }
      const stored = records(store)[scope]
      if (stored !== undefined) {
        const parsed = recordSchema.safeParse(stored)
        if (!parsed.success) fail('Web Domain storage could not be read.')
        saved = parsed.data
      }
      if (!action) {
        // Reopening is read-only on the network. Clear an already-confirmed journal without signing again.
        const pending = saved.pending
        if (pending?.kind === 'publish') {
          checkBasis(pending, pending.target)
          if (sameUrl(basis().from, pending.target)) finishPublication()
        }
        if (!saved.pending) await findSite()
        await readInfo()
      } else {
        if (saved.pending && !['status', 'retry', 'login', 'email', 'verify', 'resend', 'dismiss'].includes(action)) {
          fail('Finish the pending web address change first.')
        }
        switch (action) {
          case 'free':
          case 'custom':
            await readInfo()
            await findSite()
            if (page.address && !site && saved.session)
              fail('Sign in to the hosting account that owns this site, or remove its published address first.')
            if (!page.address && !page.canFree) fail('Free site publication is not available right now.')
            save({mode: action})
            break
          case 'login':
            save({signingIn: true, session: undefined, challenge: undefined})
            break
          case 'email': {
            const email = emailAddress(input)
            if (saved.pending && 'email' in saved.pending && !sameEmail(email, saved.pending.email)) {
              fail('Use the Seed Hosting email that started this setup.')
            }
            if (
              saved.challenge &&
              sameEmail(saved.challenge.email, email) &&
              saved.challenge.resendAllowedTime > nowMs
            ) {
              fail('Wait before requesting another verification code.')
            }
            const challenge = await host.startCode(email)
            if (!sameEmail(challenge.email, email) || !challenge.binding.trim())
              fail('Seed Hosting did not confirm the email challenge.')
            save({challenge, signingIn: true})
            break
          }
          case 'resend': {
            if (!saved.challenge) fail('Enter your hosting email first.')
            if (saved.challenge.resendAllowedTime > nowMs) fail('Wait before requesting another verification code.')
            const challenge = await host.startCode(saved.challenge.email)
            if (!sameEmail(challenge.email, saved.challenge.email) || !challenge.binding.trim())
              fail('Seed Hosting did not confirm the email challenge.')
            save({challenge})
            break
          }
          case 'verify': {
            const challenge = saved.challenge
            if (!challenge) fail('Enter your hosting email first.')
            if (!/^\d{4}$/.test(input)) fail('Enter the four-digit code.')
            if (challenge.expireTime <= nowMs) fail('This verification code expired. Send a new code.')
            const result = await host.verifyCode(challenge, input)
            if (!sameEmail(result.email, challenge.email)) fail('Seed Hosting did not confirm the email address.')
            save({challenge: undefined, signingIn: false, session: {email: result.email, token: result.sessionToken}})
            await findSite()
            break
          }
          case 'subdomain': {
            const subdomain = input.toLowerCase()
            if (!label.test(subdomain)) fail('Enter a subdomain using letters, numbers, and hyphens.')
            if (basis().from) fail('Remove the current published address before setting up a new free site.')
            if (!origin(gateway)) fail('Free publication requires an HTTPS gateway for the space.')
            const key = token()
            const email = saved.session!.email
            await readInfo()
            if (!page.canFree) fail('Free site publication is not available right now.')
            const target = `https://${subdomain}.${page.hostDomain}`
            const pending = {...basis(), kind: 'create', target, email} as const
            const existing = await ownedSites()
            if (existing.length && !existing.some((s) => sameUrl(s.url, target))) {
              fail('A hosted site already belongs to this space. Enter its existing subdomain to reconnect it.')
            }
            save({pending})
            if (!existing.some((s) => sameUrl(s.url, target))) {
              const result = await create(() => authenticated(() => host.createSite(key, subdomain)))
              if (
                result.subdomain !== subdomain ||
                result.host.toLowerCase() !== hostOf(target) ||
                origin(new URL(result.setupUrl).origin) !== target
              ) {
                fail('Seed Hosting did not return a setup link for the requested address.')
              }
              save({pending: {...pending, setupUrl: result.setupUrl}})
            }
            await resume()
            await findSite()
            break
          }
          case 'hostname': {
            const hostname = bareHost(input)
            if (!hostname) fail('Enter a hostname without https:// or a path.')
            const owned = await requireSite()
            const dnsTarget = hostOf(owned.url)
            if (hostname === dnsTarget || sameUrl(page.address, `https://${hostname}`))
              fail('This address is already published.')
            const pending = {
              ...basis(),
              kind: 'domain',
              siteId: owned.id,
              hostname,
              dnsTarget,
              email: saved.session!.email,
              status: 'waiting-dns',
            } as const
            save({pending, mode: 'custom'})
            const result = await create(() =>
              authenticated((key) => host.createDomain(key, hostname, origin(owned.url))),
            )
            if (bareHost(result.hostname) !== hostname) fail('Seed Hosting did not confirm the requested hostname.')
            save({pending: {...pending, domainId: result.domainId}})
            break
          }
          case 'status':
          case 'retry':
            await resume()
            if (!saved.pending) await findSite()
            await readInfo()
            break
          case 'rename': {
            const newName = input.toLowerCase()
            if (!label.test(newName)) fail('Enter a subdomain using letters, numbers, and hyphens.')
            const owned = await requireSite()
            if (owned.name === newName) break
            save({
              pending: {
                ...basis(),
                kind: 'rename',
                siteId: owned.id,
                oldName: owned.name,
                newName,
                oldUrl: origin(owned.url),
                email: saved.session!.email,
              },
              mode: '',
            })
            await resume()
            await findSite()
            break
          }
          case 'transfer': {
            const email = emailAddress(input)
            const owned = await requireSite()
            if (sameEmail(email, saved.session!.email)) fail('Enter a different hosting email for the transfer.')
            save({pending: {...basis(), kind: 'transfer', siteId: owned.id, email: saved.session!.email}, mode: ''})
            const result = await create(() =>
              authenticated((key) => host.transferSite(key, owned.id, email, owned.name)),
            )
            if (!sameEmail(result.email, email)) fail('Seed Hosting did not confirm the intended transfer recipient.')
            save({pending: undefined})
            page.status = 'transferred'
            site = undefined
            break
          }
          case 'remove':
            if (basis().from) await publishTarget(basis(), '')
            break
          case 'dismiss': {
            const pending = saved.pending
            // Do not let an in-flight signed change be discarded while it might still become visible.
            if (pending?.kind === 'publish' && pending.prepared && sameUrl(basis().from, pending.from)) {
              fail('Check the signed address update before dismissing it.')
            }
            save({pending: undefined, mode: '', signingIn: false, challenge: undefined})
            await findSite()
            break
          }
          default:
            fail('Unknown Web Domain action.')
        }
        // Populate the fields consumed by the UI on each action as well as on reopen.
        if (!info) await readInfo().catch(() => undefined)
      }
    } catch (e) {
      page.error =
        e instanceof DomainError || e instanceof HostingError || e instanceof HostingRegistrationError
          ? e.message
          : 'Could not complete the web address request. Try again.'
    }
    page.mode = saved.mode
    page.email = saved.challenge?.email ?? saved.session?.email ?? ''
    page.canManage = !!site && !!saved.session && page.canEdit && !!page.address && !saved.pending && !saved.signingIn
    const pending = saved.pending
    if (pending?.kind === 'create') {
      page.pendingHost = hostOf(pending.target)
      page.status = 'registering'
    }
    if (pending?.kind === 'domain') {
      page.pendingHost = pending.hostname
      page.dnsTarget = pending.dnsTarget
      page.status = pending.status
    }
    if (pending?.kind === 'publish') {
      page.pendingHost = hostOf(pending.target)
      page.status = 'publishing'
    }
    if (pending?.kind === 'rename') page.status = 'initializing'
    if (pending?.kind === 'transfer') page.status = 'error'
    if (page.canEdit) {
      if (saved.challenge) page.step = 'verify'
      else if (saved.signingIn || (!saved.session && (saved.mode || (pending && 'email' in pending))))
        page.step = 'email'
      else if (pending) page.step = 'pending'
      else if (saved.mode === 'custom' && page.canManage) page.step = 'hostname'
      else if (saved.mode && saved.session && !page.address) page.step = 'subdomain'
      else if (page.canManage) page.step = 'manage'
    }
    return page
  })
}
