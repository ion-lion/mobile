import {normalizeAgentServerUrl, safeAgentSecretTarget, type AgentSigner} from '../agents/envelope'
import {parseSeedAddress, planSeedRead} from './address'
import {hmUrl, parseRef, refOf} from './ids'
import {loadToolForm, validateToolInput, type ToolEdit, type ToolField} from './tool-form'
import {callPublishedTool, getToolHostRun, namedToolEnvironment} from './tool-runs'

export const toolType = 'hm://hyper.media/tool'
export const standaloneMessage = 'This tool is in no app or agent, so only people who can edit it can run it here. Add it to an app or an agent to use it.'
type Document = {account?: unknown; path?: unknown; version?: unknown; metadata?: Record<string, unknown>; content?: {block: {type: string; link?: string}}[]}
export type ToolDefinition = {input: string; output: string; code: string}
const string = (value: unknown) => typeof value === 'string' ? value : ''

export function toolDefinition(doc: Document): ToolDefinition {
  return {input: string(doc.metadata?.inputSchema), output: string(doc.metadata?.outputSchema), code: string(doc.metadata?.code)}
}

export function toolTarget(tool: Document, ref: string, host: Document | undefined, live: boolean) {
  const {uid, path} = parseRef(ref)
  const hostPath = path.slice(0, -1)
  const appId = hmUrl(refOf(uid, hostPath))
  const toolId = hmUrl(ref)
  const type = host?.metadata?.type
  const label = string(host?.metadata?.name) || (type === 'hm://hyper.media/agent' ? 'Agent' : 'App')
  let error = ''
  let server = ''
  const listings = (host?.content ?? []).flatMap(({block}) => {
    if (block.type !== 'Embed' || typeof block.link !== 'string') return []
    const address = parseSeedAddress(block.link)
    const plan = planSeedRead(address)
    return address.kind === 'seed' && address.source.kind === 'account' && !address.source.origin && !address.fragment &&
      plan.kind === 'read' && (plan.address.target.kind === 'publication' || plan.address.target.kind === 'resource') && plan.uid === uid && refOf(uid, plan.address.target.path) === ref ? [address] : []
  })
  if (!live || !tool.version) error = 'Run is unavailable for this historical, focused or redirected view. Open the latest tool instead.'
  else if (tool.account !== uid || tool.path !== (path.length ? `/${path.join('/')}` : '')) error = 'The publication identity could not be checked.'
  else if (!path.length || !host || (type !== 'hm://hyper.media/app' && type !== 'hm://hyper.media/agent') || !listings.length) error = standaloneMessage
  else if (host.account !== uid || host.path !== (hostPath.length ? `/${hostPath.join('/')}` : '') || !host.version) error = 'The host publication could not be checked.'
  else if (listings.some(entry => entry.rawQuery !== null)) error = 'This host lists a pinned or qualified tool. Mobile cannot run that revision here.'
  else {
    try {
      server = normalizeAgentServerUrl(namedToolEnvironment(host.metadata ?? {}))
      if (!safeAgentSecretTarget(server)) throw new Error('Unsafe host')
    } catch { error = 'The host does not name a supported app environment.'; server = '' }
  }
  return {appId, toolId, label, error, server}
}

export async function toolFields(gateway: string, doc: Document): Promise<ToolField[]> {
  const schema = doc.metadata?.inputSchema
  if (schema !== undefined && schema !== null && typeof schema !== 'string') throw new Error('The input schema reference is unreadable.')
  return loadToolForm(gateway, string(schema))
}

export async function executePublishedTool(context: Awaited<ReturnType<typeof toolTarget>>, tool: Document, fields: ToolField[], edits: ToolEdit[], signer: AgentSigner, now: number) {
  if (context.error) throw new Error(context.error)
  const validation = validateToolInput(fields, edits)
  if (validation.missing || validation.errors.length) return {errors: validation.errors.length ? validation.errors : ['Fill in the required fields.']}
  const host = await getToolHostRun(context.server, context.appId, signer, now)
  if (!host) throw new Error('This app is not running. Run it from the app’s settings.')
  if (host.appId !== context.appId) throw new Error('The app environment returned a different host.')
  const result = await callPublishedTool(context, validation.input, signer, now)
  if (result.toolVersion !== tool.version) throw new Error('The host ran a different revision. Check Calls before trying again.')
  return {errors: [], result}
}

/** Format output without surfacing file bytes (or expanding unbounded nested content). */
export function toolOutput(output: unknown) {
  const files: {name: string; size: number; data: string}[] = []
  const text = JSON.stringify(output, (_key, value) => {
    if (value && typeof value === 'object' && Object.keys(value).length === 3 &&
      typeof value.name === 'string' && typeof value.mimeType === 'string' && typeof value.data === 'string' &&
      /^[A-Za-z0-9+/]*={0,2}$/.test(value.data) && value.data.length % 4 === 0) {
      const size = value.data.length * 3 / 4 - (value.data.endsWith('==') ? 2 : value.data.endsWith('=') ? 1 : 0)
      files.push({name: value.name, size, data: value.data})
      return {file: value.name, size}
    }
    return value
  }, 2)
  return {text: text?.slice(0, 32000) ?? '', files}
}
