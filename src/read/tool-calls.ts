import {hmAddressOf, parseSeedAddress} from './address'
// pkg:read — signed, read-only history on the tool's resolved runtime server.
import {agentEndpoint, encodeAgentEnvelope} from '../agents/envelope'
import {decode} from '../crypto/cbor'
import {signerFor} from '../identity'
import {authorHref} from './ids'

type ToolCalls = {
  error: string
  rows: {id: string; href: string; status: string; preview: string; date: string}[]
  limited: boolean
  detail: {
    status: string
    when: string
    duration: string
    version: string
    versionHref: string
    caller: string
    callerHref: string
    input: string
    result: string
    resultTitle: string
  }
}

type Options = {
  store: any
  account: string
  server: string
  toolId: string
  callId: string
  now: number
  parentHref: string
}

type Call = {
  id: string
  toolId: string
  appId: string
  caller: string
  origin?: unknown
  toolVersion?: string
  input?: unknown
  output?: unknown
  error?: string
  durationMs?: number
  createdAt: number
}

const LIMIT = 50
const PREVIEW_LENGTH = 160

export function emptyToolCalls(): ToolCalls {
  return {
    error: '',
    rows: [],
    limited: false,
    detail: {
      status: '',
      when: '',
      duration: '',
      version: '',
      versionHref: '',
      caller: '',
      callerHref: '',
      input: '',
      result: '',
      resultTitle: '',
    },
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function callerOf(call: Call): {caller: string; callerHref: string} {
  const origin = call.origin
  if (isObject(origin) && (origin.kind === 'agent' || origin.kind === 'trigger') && typeof origin.documentId === 'string') {
    const address = parseSeedAddress(origin.documentId)
    if (address.kind === 'seed' && address.source.kind === 'account' && address.rawFragment === null &&
        address.rawQuery === null && (address.target.kind === 'publication' || address.target.kind === 'resource')) {
      return {caller: origin.kind === 'agent' ? 'Agent' : 'Trigger',
        callerHref: `/d/${encodeURIComponent(hmAddressOf(address.source.uid, address))}`}
    }
  }
  return {caller: call.caller ? 'Account' : '',
    callerHref: /^z[1-9A-HJ-NP-Za-km-z]{20,}$/.test(call.caller) ? authorHref(call.caller) : ''}
}

function isCall(value: unknown, toolId: string): value is Call {
  return (
    isObject(value) &&
    typeof value.id === 'string' && !!value.id && value.id !== '.' && value.id !== '..' &&
    value.toolId === toolId &&
    typeof value.appId === 'string' &&
    typeof value.caller === 'string' &&
    isNumber(value.createdAt) &&
    (value.toolVersion === undefined || typeof value.toolVersion === 'string') &&
    (value.error === undefined || typeof value.error === 'string') &&
    (value.durationMs === undefined || isNumber(value.durationMs))
  )
}

/** Plain text only, with no links or downloads inferred from payload values. */
function payloadText(payload: unknown, indent = 0): string {
  return JSON.stringify(payload, (_key, value: unknown) => {
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return '[Binary data not shown]'
    if (
      isObject(value) &&
      typeof value.name === 'string' && typeof value.mimeType === 'string' &&
      (Object.hasOwn(value, 'size') || Object.hasOwn(value, 'data'))
    ) {
      // History normally holds only these three fields. Never print an unredacted file
      // if an old or incompatible server includes the live tool result instead.
      return {name: value.name, mimeType: value.mimeType, ...(isNumber(value.size) ? {size: value.size} : {}), bytes: 'Not recorded'}
    }
    return value
  }, indent) ?? ''
}

function statusOf(call: Call): string {
  return call.error === undefined ? 'Succeeded' : 'Failed'
}

function publicationUrl(parentHref: string): URL {
  const url = new URL(parentHref)
  if (
    !['https:', 'http:', 'hm:'].includes(url.protocol) || !url.hostname || url.username || url.password
  ) throw new Error('Invalid publication URL')
  return url
}

function callHref(parentHref: string, id: string): string {
  const url = publicationUrl(parentHref)
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/:call/${encodeURIComponent(id)}`
  return url.toString()
}

function versionHref(parentHref: string, version: string): string {
  const url = publicationUrl(parentHref)
  url.searchParams.set('v', version)
  return url.toString()
}

export async function loadToolCalls(opts: Options): Promise<ToolCalls> {
  const {store, account, server, toolId, callId, now, parentHref} = opts
  const state = emptyToolCalls()
  if (!account) return {...state, error: 'Choose an identity in Me to see tool calls.'}
  if (!server) return {...state, error: 'No runtime server is available for this tool.'}
  try {
    const endpoint = new URL(agentEndpoint(server, 'message'))
    if (!['https:', 'http:'].includes(endpoint.protocol) || endpoint.username || endpoint.password)
      return {...state, error: 'The tool has an invalid runtime server URL.'}
    const signer = signerFor(store, account)
    if (!signer) return {...state, error: 'Choose an identity in Me to see tool calls.'}
    const action = callId ? {_: 'GetAppToolCall', callId} : {_: 'ListAppToolCalls', toolId, limit: LIMIT + 1}
    const response = await fetch(endpoint.toString(), {
      method: 'POST',
      redirect: 'error',
      headers: {'Content-Type': 'application/cbor', Accept: 'application/cbor'},
      body: encodeAgentEnvelope(signer, action, now) as BodyInit,
    })
    if (response.redirected) return {...state, error: 'The runtime server redirected the tool calls request.'}
    if (!response.ok) return {...state, error: `The runtime server returned HTTP ${response.status}.`}
    const reply = decode<unknown>(new Uint8Array(await response.arrayBuffer()))
    const invalid = {...state, error: 'The runtime server returned an invalid tool calls response.'}
    if (!isObject(reply)) return invalid

    if (callId) {
      if (reply._ !== 'AppToolCallResponse' || !isCall(reply.call, toolId) || reply.call.id !== callId)
        return invalid
      const call = reply.call
      const version = call.toolVersion ?? ''
      const failed = call.error !== undefined
      return {
        ...state,
        detail: {
          status: statusOf(call),
          when: new Date(call.createdAt).toLocaleString(),
          duration: call.durationMs === undefined ? '' : `${call.durationMs} ms`,
          version,
          versionHref: version ? versionHref(parentHref, version) : '',
          ...callerOf(call),
          input: payloadText(call.input, 2),
          result: failed ? call.error || '""' : payloadText(call.output, 2),
          resultTitle: failed ? 'Error' : 'Result',
        },
      }
    }

    if (reply._ !== 'ListAppToolCallsResponse' || !Array.isArray(reply.calls)) return invalid
    const calls = reply.calls as unknown[]
    if (!calls.every((call): call is Call => isCall(call, toolId))) return invalid
    return {
      ...state,
      limited: calls.length > LIMIT,
      // Seed sends newest first; keep its ordering (including any ties).
      rows: calls.slice(0, LIMIT).map((call) => {
        const input = payloadText(call.input)
        return {
          id: call.id,
          href: callHref(parentHref, call.id),
          status: statusOf(call),
          preview: input.length > PREVIEW_LENGTH ? `${input.slice(0, PREVIEW_LENGTH - 1)}…` : input,
          date: new Date(call.createdAt).toDateString() === new Date(now).toDateString()
            ? new Date(call.createdAt).toLocaleTimeString('en-US', {hour: 'numeric', minute: '2-digit'})
            : new Date(call.createdAt).toLocaleDateString('en-US', {month: 'short', day: 'numeric'}),
        }
      }),
    }
  } catch {
    // Do not surface response bodies, decoder excerpts, URLs, or secret-store exceptions.
    return {...state, error: 'Could not load tool calls from the runtime server.'}
  }
}
