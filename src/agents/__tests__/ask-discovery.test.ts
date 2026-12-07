import {afterEach, expect, mock, test} from 'bun:test'
import {decode} from '../../crypto/cbor'
import {discoverAskAgentIds} from '../ask-discovery'

const originalFetch = globalThis.fetch
const reader = 'https://reader.example/site/'
const space = 'z6MkuBbsB1HbSNXLvJCRCrPhimY6g7tzhr4qvcYKPuSZzhno'
const configured = 'https://agents.example/environment'
const mount = (path: string, agentServerUrl = configured) => ({
  account: space,
  path,
  metadata: {type: 'hm://hyper.media/agent', agentServerUrl},
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

test('queries Seed with CBOR, follows tokens, and returns only configured-server mounts in path order', async () => {
  const {path: _path, ...home} = mount('')
  const fetcher = mock(async (_url: string, _init: RequestInit) => Response.json({}))
  fetcher.mockResolvedValueOnce(Response.json({
    documents: [
      home,
      mount('/a/helper', 'https://AGENTS.example:443/environment/'),
      mount('/z'),
      mount('/b', 'https://agents.example/other'),
      mount('/c', 'https://foreign.example/environment'),
      mount('/d', 'https://login@agents.example/environment'),
      {...mount('/e'), account: 'other-space'},
      {...mount('/f'), metadata: {agentServerUrl: configured}},
      mount('not-a-document-path'),
    ],
    nextPageToken: 'opaque-next-page',
  }))
  fetcher.mockResolvedValueOnce(Response.json({documents: [mount('/a/helper'), mount('/g')]}))
  globalThis.fetch = fetcher as unknown as typeof fetch

  expect(await discoverAskAgentIds(reader, space, configured)).toEqual([
    `hm://${space}/a/helper`,
    `hm://${space}/g`,
    `hm://${space}/z`,
  ])
  expect(fetcher).toHaveBeenCalledTimes(2)
  const query = {
    filter: {and: {filters: [
      {spaceMatch: {space}},
      {comparison: {key: 'type', operator: 'EQUAL', value: {stringValue: 'hm://hyper.media/agent'}}},
      {exists: {key: 'agentServerUrl'}},
    ]}},
    sort: [{attribute: 'BUILTIN_SORT_ATTRIBUTE_PATH'}],
    pageSize: 100,
  }
  for (const [index, [url, init]] of fetcher.mock.calls.entries()) {
    expect(url).toBe('https://reader.example/site/api/QueryDocuments')
    expect(init.method).toBe('POST')
    expect(init.redirect).toBe('error')
    expect(init.headers).toEqual({Accept: 'application/json', 'Content-Type': 'application/cbor'})
    expect(decode(init.body as Uint8Array)).toEqual(index ? {...query, pageToken: 'opaque-next-page'} : query)
  }
})

test('an empty protobuf response is a successful empty result; no configured server means no fetch', async () => {
  const fetcher = mock(async () => Response.json({}))
  globalThis.fetch = fetcher as unknown as typeof fetch
  expect(await discoverAskAgentIds(reader, space, '')).toEqual([])
  expect(fetcher).not.toHaveBeenCalled()
  expect(await discoverAskAgentIds(reader, space, configured)).toEqual([])
  expect(fetcher).toHaveBeenCalledTimes(1)
})

test('rejects a failed query or repeated page token rather than returning partial discovery', async () => {
  const fetcher = mock(async () => Response.json({documents: [mount('/a')], nextPageToken: 'loop'}))
  fetcher.mockResolvedValueOnce(new Response(null, {status: 405}))
  globalThis.fetch = fetcher as unknown as typeof fetch
  await expect(discoverAskAgentIds(reader, space, configured)).rejects.toThrow('HTTP 405')
  await expect(discoverAskAgentIds(reader, space, configured)).rejects.toThrow('Repeated QueryDocuments page token')
  expect(fetcher).toHaveBeenCalledTimes(3)
})
