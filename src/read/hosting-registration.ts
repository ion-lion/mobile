import {z} from 'zod/v3'
import {decodeEnvelope} from './superjson'

const configSchema = z.object({
  registeredAccountUid: z.string().min(1).optional(),
  peerId: z.string().trim().min(1),
  addrs: z.array(z.string()).optional(),
})
const registeredSchema = z.object({message: z.literal('Success')})
const discoverySchema = z.discriminatedUnion('state', [
  z.object({state: z.literal('found'), version: z.string()}),
  z.object({state: z.literal('pending')}),
  z.object({state: z.literal('failed')}),
])

export type HostingRegistrationInput = {
  setupUrl: string
  /** Expected HTTPS site origin from Seed Hosting or independently confirmed by the user. */
  siteUrl: string
  /** Trusted gateway origin to which this space's signed root was published. */
  gatewayUrl: string
  accountUid: string
  /** Current root revision already published to the gateway (before setting siteUrl). */
  version: string
  signal?: AbortSignal
}

type RegistrationFailure = 'invalid-input' | 'wrong-account' | 'source-unavailable' | 'unconfirmed' | 'sync-pending'

export class HostingRegistrationError extends Error {
  constructor(readonly code: RegistrationFailure, message: string, readonly status?: number) {
    super(message)
  }
}

function httpsUrl(input: string): URL | null {
  try {
    const url = new URL(input)
    return url.protocol === 'https:' && !url.username && !url.password ? url : null
  } catch {
    return null
  }
}

/**
 * Claim a site through its web API, then confirm the account and exact root revision.
 * On an uncertain result, retry with the same setup link, not another createSite call.
 * This may have claimed the site even if discovery is pending. It never signs metadata.
 */
export async function registerHostingSite(
  {setupUrl, siteUrl, gatewayUrl, accountUid, version, signal}: HostingRegistrationInput,
  request: typeof fetch = fetch,
): Promise<string> {
  const setup = httpsUrl(setupUrl)
  const site = httpsUrl(siteUrl)
  const gateway = httpsUrl(gatewayUrl)
  const secrets = setup?.searchParams.getAll('secret')
  const secret = secrets?.[0]
  if (
    !setup || !site || !gateway || site.href !== `${site.origin}/` || gateway.href !== `${gateway.origin}/` ||
    setup.origin !== site.origin || setup.pathname !== '/hm/register' || setup.href.includes('#') ||
    secrets?.length !== 1 || !secret?.trim() || !accountUid.trim() || !version.trim()
  ) {
    throw new HostingRegistrationError('invalid-input', 'Use the setup link for the confirmed HTTPS site and a published space revision.')
  }

  async function get<T>(
    schema: z.ZodType<T>, url: string, code: RegistrationFailure, message: string,
    body?: object, envelope = false,
  ): Promise<T> {
    let status: number | undefined
    try {
      const response = await request(url, {
        method: body ? 'POST' : 'GET',
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        headers: {Accept: 'application/json', ...(body && {'Content-Type': 'application/json'})},
        body: body ? JSON.stringify(body) : undefined,
        signal,
        exactTimeout: 15000,
      } as RequestInit)
      status = response.status
      if (response.ok && !response.redirected) {
        const data = await response.json()
        const parsed = schema.safeParse(envelope ? decodeEnvelope(data) : data)
        if (parsed.success) return parsed.data
      }
    } catch {
      // Error bodies and transport exceptions can contain private setup details.
    }
    throw new HostingRegistrationError(code, message, status)
  }

  async function confirmRevision(origin: string, code: 'source-unavailable' | 'sync-pending', message: string) {
    const params = new URLSearchParams({uid: accountUid, path: '', v: version})
    // DiscoveryStatus is backed by the local daemon; Resource can fall back to an upstream HTTP server.
    const result = await get(discoverySchema, `${origin}/api/DiscoveryStatus?${params}`, code, message, undefined, true)
    if (result.state !== 'found' || result.version !== version) throw new HostingRegistrationError(code, message)
  }

  const siteConfigUrl = `${site.origin}/hm/api/config`
  const unconfirmed = 'Could not confirm site registration. Try again with the same setup link.'
  const wrongAccount = 'This site is already registered to another space.'
  const sourceUnavailable = 'The gateway could not confirm the published space revision or provide a usable source peer.'
  const readSiteConfig = () => get(configSchema, siteConfigUrl, 'unconfirmed', unconfirmed)
  const target = await readSiteConfig()
  if (target.registeredAccountUid && target.registeredAccountUid !== accountUid) {
    throw new HostingRegistrationError('wrong-account', wrongAccount)
  }
  if (!target.registeredAccountUid) {
    const source = gateway.origin === site.origin
      ? target
      : await get(configSchema, `${gateway.origin}/hm/api/config`, 'source-unavailable', sourceUnavailable)
    const samePeer = source.peerId === target.peerId
    const addrs = samePeer ? [] : (source.addrs ?? []).filter((addr) => addr.startsWith('/') && !/\s/.test(addr))
    if (!samePeer && !addrs.length) throw new HostingRegistrationError('source-unavailable', sourceUnavailable)
    await confirmRevision(gateway.origin, 'source-unavailable', sourceUnavailable)
    await get(registeredSchema, `${site.origin}/hm/api/register`, 'unconfirmed', unconfirmed, {
      registrationSecret: secret,
      accountUid,
      peerId: source.peerId,
      addrs,
    })
    const {registeredAccountUid} = await readSiteConfig()
    if (registeredAccountUid !== accountUid) {
      if (registeredAccountUid) throw new HostingRegistrationError('wrong-account', wrongAccount)
      throw new HostingRegistrationError('unconfirmed', unconfirmed)
    }
  }
  await confirmRevision(site.origin, 'sync-pending', 'The site is registered, but the published revision is not confirmed yet. Try again with the same setup link.')
  return site.origin
}
