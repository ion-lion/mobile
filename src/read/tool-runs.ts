import {agentEndpoint, encodeAgentEnvelope, normalizeAgentServerUrl, safeAgentSecretTarget, type AgentSigner} from '../agents/envelope'
import {decode} from '../crypto/cbor'

type Data = Record<string, unknown>
type HostedTool = {server: string; appId: string; toolId: string}
export type ToolResult = {durationMs?: number; output?: unknown; error?: string; logs?: string; callId?: string; toolVersion?: string}

function record(value: unknown): Data | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Data : undefined
}

/** Use the verified document's host environment, not the viewer's agent setting. */
export function namedToolEnvironment(metadata: Data): string {
  for (const key of ['appEnvironmentUrl', 'agentServerUrl']) {
    const candidate = metadata[key]
    if (typeof candidate === 'string' && candidate.trim()) return candidate
  }
  return ''
}

async function action(server: string, signer: AgentSigner, now: number, payload: Data, execution: boolean): Promise<Data> {
  const base = normalizeAgentServerUrl(server)
  if (!safeAgentSecretTarget(base)) throw new Error('Use an HTTPS app environment.')
  const body = encodeAgentEnvelope(signer, payload, now)
  const unavailable = () => new Error(execution
    ? 'The run outcome is unknown. Check Calls before trying again.'
    : 'Could not check the app environment.')
  let response: Response
  let reply: Data | undefined
  try {
    response = await fetch(agentEndpoint(base, 'message'), {
      method: 'POST',
      headers: {'Content-Type': 'application/cbor', Accept: 'application/cbor'},
      redirect: 'error',
      exactTimeout: execution ? 120_000 : 15_000,
      body: body as BodyInit,
    } as RequestInit)
    reply = record(decode(new Uint8Array(await response.arrayBuffer())))
  } catch {
    throw unavailable()
  }
  if (reply?._ === 'Error' && response.status < 500 && typeof reply.message === 'string') throw new Error(reply.message)
  if (!response.ok || !reply || reply._ === 'Error') throw unavailable()
  return reply
}

export async function getToolHostRun(server: string, appId: string, signer: AgentSigner, now: number) {
  const reply = await action(server, signer, now, {_: 'GetAppRun', appId}, false)
  if (reply._ !== 'AppRunResponse' || (reply.run !== null && !record(reply.run))) {
    throw new Error('The app environment returned an unreadable status.')
  }
  return record(reply.run) ?? null
}

function result(row: Data): ToolResult {
  return {
    ...(typeof row.durationMs === 'number' && Number.isFinite(row.durationMs) && row.durationMs >= 0 ? {durationMs: row.durationMs} : {}),
    ...(Object.hasOwn(row, 'output') ? {output: row.output} : {}),
    ...(typeof row.error === 'string' ? {error: row.error} : {}),
  }
}

/** Only explicit Run may call this. The host (not the requested document URL) chooses the code version. */
export async function callPublishedTool(target: HostedTool, input: unknown, signer: AgentSigner, now: number): Promise<ToolResult> {
  const {server, appId, toolId} = target
  const reply = await action(server, signer, now, {_: 'CallAppTool', appId, toolId, input}, true)
  const call = record(reply.call)
  if (reply._ !== 'AppToolCallResponse' || !call || call.appId !== appId || call.toolId !== toolId ||
    call.caller !== signer.accountId || typeof call.id !== 'string' || !call.id) {
    throw new Error('The run outcome is unknown. Check Calls before trying again.')
  }
  return {...result(call), callId: call.id, ...(typeof call.toolVersion === 'string' ? {toolVersion: call.toolVersion} : {})}
}

/** Server checks writer permissions. A draft test never returns a persisted call ID. */
export async function testToolDraft(target: HostedTool, draft: {source: string; publicConfig?: unknown}, input: unknown, signer: AgentSigner, now: number): Promise<ToolResult> {
  const {server, appId, toolId} = target
  const reply = await action(server, signer, now, {_: 'TestAppTool', appId, toolId, source: draft.source, publicConfig: draft.publicConfig, input}, true)
  const test = record(reply.test)
  if (reply._ !== 'AppToolTestResponse' || !test) throw new Error('The draft run outcome is unknown.')
  return {...result(test), ...(typeof test.logs === 'string' ? {logs: test.logs} : {})}
}
