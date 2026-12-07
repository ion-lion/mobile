import {z} from 'zod/v3'

// Wire contract shared with the desktop and web hosting clients. This client
// handles hosting only; it never signs or publishes space metadata.
const info = z.object({
  hostDomain: z.string().optional(),
  serviceErrorMessage: z.string().optional(),
  minimumAppVersion: z.string().optional(),
  pricing: z.object({free: z.object({siteCount: z.number()}).nullable()}).optional(),
})
const challenge = z.object({
  status: z.literal('code-sent'),
  email: z.string(),
  binding: z.string(),
  expireTime: z.number(),
  resendAllowedTime: z.number(),
})
const auth = z.discriminatedUnion('status', [
  z.object({status: z.literal('success'), sessionToken: z.string().min(1), email: z.string()}),
  z.object({status: z.literal('error')}),
])
const domain = z.object({status: z.enum(['WaitingForDNS', 'Initializing', 'Error', 'Active'])})

const httpsSiteUrl = z.string().url().refine(value => new URL(value).protocol === "https:")
const site = z.object({
  id: z.string().min(1),
  name: z.string(),
  url: httpsSiteUrl,
  activeConfig: z.object({registeredAccountUid: z.string().optional()}).nullable(),
  customDomains: z.array(z.string()).default([]),
  services: z.array(
    z.object({
      serviceEnd: z.string().nullable(),
      plan: z.object({dedicatedServerType: z.string().nullable().optional()}),
    }),
  ),
})
const siteList = z.array(site)
const siteCreated = z.object({
  subdomain: z.string(),
  host: z.string().min(1),
  registrationSecret: z.string().min(1),
  setupUrl: httpsSiteUrl,
})
const domainCreated = z.object({hostname: z.string(), domainId: z.string().min(1)})
const domains = z.array(z.object({hostname: z.string()}))
const siteRenamed = site.pick({id: true, name: true, url: true})
const siteTransferred = z.object({success: z.literal(true), email: z.string()})

export type HostedSite = z.infer<typeof site>

function idSegment(id: string, kind: 'site' | 'domain'): string {
  // Reject dot segments before URL parsing can normalize the request path.
  if (!id || id === '.' || id === '..') throw new Error(`Invalid hosting ${kind} ID.`)
  return encodeURIComponent(id)
}

export class HostingError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

/** The caller supplies the app's granted hosting origin, never a space's publication URL. */
export function hostingClient(origin: string, request: typeof fetch = fetch) {
  const base = new URL(origin)
  if (base.href !== `${base.origin}/` || base.username || base.password || base.protocol !== 'https:') {
    throw new Error('Invalid Seed Hosting origin.')
  }

  async function send<S extends z.ZodTypeAny>(
    schema: S,
    path: string,
    options: {body?: object; method?: 'PATCH'; token?: string; signal?: AbortSignal} = {},
  ): Promise<z.output<S>> {
    const {body, method, token, signal} = options
    if (token !== undefined && !token.trim()) throw new HostingError(401, 'Sign in to Seed Hosting first.')
    const response = await request(`${base.origin}/api/${path}`, {
      method: method ?? (body ? 'POST' : 'GET'),
      redirect: 'error',
      credentials: 'omit',
      headers: {
        ...(body ? {'Content-Type': 'application/json'} : {}),
        ...(token ? {Authorization: `Bearer ${token}`} : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal,
    })
    if (!response.ok) throw new HostingError(response.status, 'Seed Hosting could not complete the request.')
    const parsed = schema.safeParse(await response.json().catch(() => null))
    if (!parsed.success) throw new HostingError(response.status, 'Unexpected response from Seed Hosting.')
    return parsed.data
  }

  return {
    info: (signal?: AbortSignal) => send(info, 'info', {signal}),
    startCode: (email: string) => send(challenge, 'auth/code/start', {body: {email: email.trim()}}),
    verifyCode: ({email, binding}: z.infer<typeof challenge>, code: string) => {
      if (!/^\d{4}$/.test(code)) throw new HostingError(0, 'Enter the four-digit code.')
      const wrongCode = 'The code is wrong or has expired. Try again or send a new code.'
      return send(auth, 'auth/code/verify', {body: {email, binding, code}}).then(
        (result) => {
          if (result.status === 'error') throw new HostingError(200, wrongCode)
          return result
        },
        (error: unknown) => {
          if (error instanceof HostingError && [400, 401, 403, 410].includes(error.status)) {
            throw new HostingError(error.status, wrongCode)
          }
          throw error
        },
      )
    },
    sites: (token: string) => send(siteList, 'sites', {token}),
    createSite: (token: string, subdomain: string) => send(siteCreated, 'sites', {token, body: {subdomain}}),
    createDomain: (token: string, hostname: string, currentSiteUrl: string) =>
      send(domainCreated, 'domains', {token, body: {hostname, currentSiteUrl}}),
    siteDomains: (token: string, id: string) => send(domains, `sites/${idSegment(id, 'site')}/domains`, {token}),
    renameSite: (token: string, id: string, name: string, currentName: string) =>
      send(siteRenamed, `sites/${idSegment(id, 'site')}`, {token, method: 'PATCH', body: {name, currentName}}),
    transferSite: (token: string, id: string, email: string, currentName: string) =>
      send(siteTransferred, `sites/${idSegment(id, 'site')}/transfer`, {token, body: {email, currentName}}),
    domainStatus: (token: string, id: string, signal?: AbortSignal) =>
      send(domain, `domains/${idSegment(id, 'domain')}`, {token, signal}),
  }
}
