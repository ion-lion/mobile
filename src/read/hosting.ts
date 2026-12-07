import {z} from 'zod'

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

  async function send<T>(
    schema: z.ZodType<T>,
    path: string,
    options: {body?: object; token?: string; signal?: AbortSignal} = {},
  ): Promise<T> {
    const {body, token, signal} = options
    const response = await request(`${base.origin}/api/${path}`, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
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
    domainStatus: (token: string, id: string, signal?: AbortSignal) => {
      // Reject dot segments before URL parsing can normalize the request path.
      if (!id || id === '.' || id === '..') throw new Error('Invalid hosting domain ID.')
      return send(domain, `domains/${encodeURIComponent(id)}`, {token, signal})
    },
  }
}
