import {MOCK_AGENTS_URL} from '../mock-agents/settings'

// The same synthetic site as the immutable localhost gateway. Never proxy these resources.
const account = 'z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53'
const appPath = '/weather'
const appId = `hm://${account}${appPath}`
const toolId = `${appId}/forecast`
const emptyId = `${appId}/unused`
const version = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
const call = {id: 'e8996e65-ed91-46a7-b07c-f39ecfd23078', appId, toolId, caller: account, createdAt: 1738368000000,
  origin: {kind: 'trigger', documentId: `${appId}/schedule`}, durationMs: 17, toolVersion: version, input: 12, output: false}

export function toolCallsResource(id: string | null) {
  if (id !== appId && id !== toolId && id !== emptyId) return null
  const owner = id === appId
  const metadata = owner
    ? {name: 'Fixture weather app', type: 'hm://hyper.media/app', appEnvironmentUrl: MOCK_AGENTS_URL}
    : {name: id === toolId ? 'Fixture forecast' : 'Unused fixture tool', type: 'hm://hyper.media/tool'}
  return {type: 'document', document: {account, path: id.slice(`hm://${account}`.length), version, metadata, authors: [account],
    content: owner ? [toolId, emptyId].map(link => ({block: {id: link.split('/').at(-1), type: 'Embed', link}})) : []}}
}

// Called only after the agents mock verifies the CBOR envelope's signature and timestamp.
export function toolCallsAction(action: Record<string, unknown>) {
  if (action._ === 'ListAppToolCalls' && (action.toolId === toolId || action.toolId === emptyId))
    return {_: 'ListAppToolCallsResponse', calls: action.toolId === emptyId ? [] : [call]}
  if (action._ === 'GetAppToolCall' && action.callId === call.id)
    return {_: 'AppToolCallResponse', call}
  return {_: 'Error', message: 'No such fixture tool or call'}
}
