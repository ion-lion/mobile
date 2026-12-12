import {afterEach, expect, test} from 'bun:test'
import {CID} from 'multiformats/cid'
import {base58btc} from 'multiformats/bases/base58'
import {cidFromBytes, keyPairFromPrivateKey, signerFromKeyPair, verifyBlob} from '../../crypto'
import {decode, encode} from '../../crypto/cbor'
import {removeKey, saveKey, type SecretStore} from '../../identity'
import {canWriteHostTools, toolWriteReview, writeHostTool} from '../host-tool-write'

const SERVER = 'https://seed.example'
const OWNER = keyPairFromPrivateKey(new Uint8Array(32).fill(5))
const WRITER = keyPairFromPrivateKey(new Uint8Array(32).fill(9))
const HOST = `${OWNER.accountId}/apps/host`
const TOOL = 'hm://hyper.media/tool'
const GENESIS = cidFromBytes(encode('genesis'))
const HEAD = cidFromBytes(encode('head'))
const OTHER = cidFromBytes(encode('other'))
const NEXT = cidFromBytes(encode('next'))
const V1 = cidFromBytes(encode('v1')).toString()
const V2 = cidFromBytes(encode('v2')).toString()
const NOW = 1796669999000
const LINK = `hm://${HOST}/local`
const rawFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = rawFetch })

function store(key = OWNER): SecretStore {
  const records = new Map<string, string>()
  const value = {
    get: (name: string) => records.get(name) ?? null,
    set: (name: string, data: string) => { records.set(name, data) },
    forget: (name: string) => { records.delete(name) },
  }
  saveKey(value, key, 'Test identity', NOW)
  return value
}

const card = (link = LINK, id = 'embed000') => ({
  block: {id, type: 'Embed', link, revision: HEAD.toString(), attributes: {view: 'Card', width: 240}},
})
const paragraph = (id = 'body0000') => ({block: {id, type: 'Paragraph', text: 'Keep this'}})
const read = (document: unknown) => ({type: 'document', document})
const response = (json: unknown) => Response.json({json})
const address = (path: string) => `hm://${path}`

let reviewFor = (_kind: string, _url: string) => ""

function fixture(content: any[] = [paragraph(), card()]) {
  const state = {
    host: {
      account: OWNER.accountId, path: '/apps/host', version: HEAD.toString(), genesis: GENESIS.toString(),
      generationInfo: {generation: '17'}, content, updateTime: new Date(NOW - 1).toISOString(),
      metadata: {type: 'hm://hyper.media/app', name: 'Leave unchanged'}, visibility: 1,
    },
    calls: [] as {endpoint: string; id?: string; body?: any}[],
    sent: [] as {cid: string; data: Uint8Array; value: any}[][],
    history: [
      {id: HEAD.toString(), deps: [GENESIS.toString()]},
      {id: GENESIS.toString(), deps: [] as string[]},
    ],
    grant: [] as any[],
    proof: undefined as Uint8Array | undefined,
    hostRead: undefined as (() => Response | undefined) | undefined,
    toolRead: undefined as ((id: string) => unknown) | undefined,
    historyRead: undefined as (() => void) | undefined,
    publish: undefined as (() => Response | void) | undefined,
    prepare: undefined as ((body: any) => Response) | undefined,
  }
  reviewFor = (kind, url) => toolWriteReview(state.host, kind === 'add' ? undefined :
    state.host.content.find((node) => node.block.link === url)?.block ?? card(url).block)
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const endpoint = url.pathname.split('/').at(-1)!
    const id = url.searchParams.get('id') ?? url.searchParams.get('targetId') ?? undefined
    const body = init?.method === 'POST' ? decode<any>(init.body as Uint8Array) : undefined
    state.calls.push({endpoint, id, body})
    if (url.pathname.startsWith('/ipfs/')) return new Response(state.proof)
    if (endpoint === 'Resource') {
      if (id === address(HOST)) return state.hostRead?.() ?? response(read(state.host))
      return response(state.toolRead?.(id!) ?? read({
        account: OWNER.accountId, path: new URL(id!).pathname, visibility: 1,
        metadata: {type: TOOL}, version: new URL(id!).searchParams.get('v') ?? V2,
      }))
    }
    if (endpoint === 'ListCapabilities') return response({capabilities: state.grant})
    if (endpoint === 'ListChanges') {
      const latestVersion = state.host.version
      const changes = state.history
      state.historyRead?.()
      return response({latestVersion, changes})
    }
    if (endpoint === 'PrepareDocumentChange') {
      if (state.prepare) return state.prepare(body)
      const id = body.changes[0].op.value.blockId
      const unsigned = encode({
        type: 'Change', genesis: GENESIS, deps: state.host.version.split('.').map((head) => CID.parse(head)),
        body: {ops: [{type: 'MoveBlocks', blocks: [id], ref: [11, 2, 9400000000000000000n]}]},
      })
      return Response.json({json: {unsignedChange: [...unsigned]}, meta: {values: {unsignedChange: [['typed-array', 'Uint8Array']]}}})
    }
    if (endpoint !== 'PublishBlobs') throw new Error(`Unexpected API ${endpoint}`)
    expect(url.origin).toBe(SERVER)
    expect((init?.headers as Record<string, string>)['Content-Type']).toBe('application/cbor')
    const blobs = body.blobs.map(({cid, data}: {cid: string; data: Uint8Array}) => ({cid, data, value: decode(data)}))
    state.sent.push(blobs)
    const forced = state.publish?.()
    if (forced) return forced
    const change = blobs.find(({value}: any) => value.type === 'Change')
    const ref = blobs.find(({value}: any) => value.type === 'Ref')
    expect(verifyBlob(change.data)).toBe(true)
    expect(verifyBlob(ref.data)).toBe(true)
    expect(change.cid).toBe(cidFromBytes(change.data).toString())
    expect(ref.value.heads[0].toString()).toBe(change.cid)
    expect(ref.value.genesisBlob.toString()).toBe(GENESIS.toString())
    expect(ref.value.path).toBe('/apps/host')
    expect(ref.value.generation).toBe(17)
    for (const op of change.value.body.ops) {
      if (op.type === 'DeleteBlocks') state.host.content = state.host.content.filter(({block}) => !op.blocks.includes(block.id))
      if (op.type === 'ReplaceBlock') {
        const {id, type, link, text, annotations, ...attributes} = op.block
        const block = {id, type, link, text, annotations, attributes, revision: change.cid}
        const i = state.host.content.findIndex((node) => node.block.id === id)
        if (i < 0) state.host.content.push({block})
        else state.host.content[i] = {...state.host.content[i], block}
      }
    }
    state.host.version = change.cid
    state.history = [{id: change.cid, deps: change.value.deps.map(String)}, ...state.history]
    return response({cids: blobs.map(({cid}: any) => cid)})
  }) as typeof fetch
  return state
}

const act = (kind: string, url = LINK, version = '', keys = store(), account = OWNER.accountId, review = reviewFor(kind, url)) =>
  writeHostTool(keys, SERVER, HOST, account, {kind, url, version, review}, NOW)
const ok = {error: '', stale: false}

async function writerGrant(path = '/apps', role = 'WRITER') {
  const owner = signerFromKeyPair(OWNER)
  const delegate = signerFromKeyPair(WRITER).principal
  const unsigned = {type: 'Capability', role, signer: owner.principal, delegate, path, ts: NOW - 5, sig: new Uint8Array(64)}
  const data = encode({...unsigned, sig: await owner.sign(encode(unsigned))})
  const grant = {id: cidFromBytes(data).toString(), issuer: OWNER.accountId, account: OWNER.accountId, delegate: WRITER.accountId, role, path}
  return {grant, data}
}

test('pin signs exactly the reviewed revision, preserves the rest of the card/body, and Update remains pinned', async () => {
  const sourceLink = `https://origin.example/hm/${HOST}/local?extra=keep`
  const source = card(sourceLink)
  const state = fixture([source, paragraph()])
  expect(await act('pin', sourceLink, V1)).toEqual(ok)
  expect(state.calls.some(({id}) => id === `${LINK}?v=${V1}`)).toBe(true)
  const pinned = `${sourceLink}&v=${V1}`
  expect(state.host.content[0].block.link).toBe(pinned)
  expect(state.sent[0]![0]!.value.body.ops).toEqual([
    {type: 'ReplaceBlock', block: {id: source.block.id, type: 'Embed', link: pinned, view: 'Card', width: 240}},
  ])
  expect(state.host.content[1]).toEqual(paragraph())
  expect(state.host.metadata.name).toBe('Leave unchanged')
  expect(await act('update', pinned, V2)).toEqual(ok)
  const updated = `${sourceLink}&v=${V2}`
  expect(state.host.content[0].block.link).toBe(updated)
  expect(await act('follow', updated)).toEqual(ok)
  expect(state.host.content[0].block.link).toBe(sourceLink)
})

test('removes an unresolved link without reading or writing the target', async () => {
  const broken = `${LINK}?v=${V1}`
  const state = fixture([card(broken), paragraph()])
  state.toolRead = () => { throw new Error('Must not read the source') }
  expect(await act('remove', broken)).toEqual(ok)
  expect(state.host.content).toEqual([paragraph()])
  expect(state.sent[0]![0]!.value.body.ops).toEqual([{type: 'DeleteBlocks', blocks: ['embed000']}])
})

test('adds a verified direct public tool at the tail without moving unrelated blocks, and guards against duplicates', async () => {
  const other = `${LINK}-other`
  const state = fixture([card(other), paragraph()])
  expect(await act('add')).toEqual(ok)
  const [move, block] = state.sent[0]![0]!.value.body.ops
  expect(move).toEqual({type: 'MoveBlocks', parent: '', blocks: [block.block.id], ref: [11, 2, 9400000000000000000n]})
  expect(state.calls.find(({endpoint}) => endpoint === 'PrepareDocumentChange')?.body.changes[0].op.value.leftSibling).toBe('body0000')
  expect(state.host.content.map(({block}) => block.link)).toEqual([other, undefined, LINK])
  expect((await act('add')).stale).toBe(true)
  expect(state.sent).toHaveLength(1)
})

test('Add does not list private tools, non-tools, remote children, nested children, or redirects', async () => {
  const state = fixture([])
  for (const url of [LINK + '/nested', `hm://${WRITER.accountId}/apps/host/local`, LINK + `?v=${V1}`]) {
    expect((await act('add', url)).error).toContain('direct public tool child')
  }
  for (const doc of [
    {visibility: 2, metadata: {type: TOOL}},
    {visibility: 1, metadata: {type: 'hm://hyper.media/page'}},
  ]) {
    state.toolRead = () => read({...doc, account: OWNER.accountId, path: '/apps/host/local', version: V2})
    expect((await act('add')).error).toContain('direct public tool child')
  }
  state.toolRead = () => ({type: 'redirect', redirectTarget: {id: `${LINK}-other`}})
  expect((await act('add')).error).not.toBe('')
  expect(state.sent).toHaveLength(0)
})

test('fails without a reviewed revision or when the returned tool is not that revision', async () => {
  const state = fixture()
  expect((await act('pin')).error).toContain('reviewed tool version')
  state.toolRead = () => read({account: OWNER.accountId, path: '/apps/host/local', version: V2, metadata: {type: TOOL}})
  expect((await act('pin', LINK, V1)).error).toContain('requested document version')
  expect(state.sent).toHaveLength(0)
})

test('uses all freshly rebased host heads but refuses a target change during the write', async () => {
  const state = fixture()
  state.historyRead = () => {
    state.historyRead = undefined
    state.host.version = `${OTHER}.${HEAD}`
    state.history = [{id: OTHER.toString(), deps: [GENESIS.toString()]}, ...state.history]
    state.host.content.unshift(paragraph('added000'))
  }
  expect(await act('pin', LINK, V1)).toEqual(ok)
  expect(new Set(state.sent[0]![0]!.value.deps.map(String))).toEqual(new Set([OTHER.toString(), HEAD.toString()]))
  expect(state.sent[0]![0]!.value.depth).toBe(2)
  expect(state.host.content[0]).toEqual(paragraph('added000'))
  const pinned = `${LINK}?v=${V1}`
  state.historyRead = () => {
    state.historyRead = undefined
    state.host.version = NEXT.toString()
    state.host.content[2] = card(`${LINK}?v=${V2}`)
  }
  expect((await act('remove', pinned)).stale).toBe(true)
  expect(state.sent).toHaveLength(1)
})

test('rejects stale URLs, equivalent duplicate declarations and historical host arguments', async () => {
  const state = fixture([card(`${LINK}?v=${V1}`)])
  expect((await act('remove')).stale).toBe(true)
  state.host.content = [card(), card(`https://seed.example/hm/${HOST}/%6cocal?v=${V2}`, 'dup00000')]
  expect((await act('remove')).stale).toBe(true)
  expect((await writeHostTool(store(), SERVER, `${HOST}?v=${V1}`, OWNER.accountId, {kind: 'remove', url: LINK, version: '', review: reviewFor('remove', LINK)}, NOW)).error).not.toBe('')
  expect(state.sent).toHaveLength(0)
})

test('validates scoped authorization and publishes the actual grant and a delegate-signed Ref', async () => {
  const state = fixture()
  const keys = store(WRITER)
  const {data, grant} = await writerGrant()
  for (const invalid of [{...grant, path: '/app'}, {...grant, noRecursive: true}, {...grant, issuer: WRITER.accountId}, {...grant, role: 'VIEWER'}]) {
    state.grant = [invalid]
    expect(await canWriteHostTools(keys, SERVER, HOST, WRITER.accountId)).toBe(false)
    expect((await act('remove', LINK, '', keys, WRITER.accountId)).error).toContain('write access')
  }
  expect(state.sent).toHaveLength(0)
  state.grant = [grant]
  state.proof = data
  expect(await canWriteHostTools(keys, SERVER, HOST, WRITER.accountId)).toBe(true)
  expect(await act('remove', LINK, '', keys, WRITER.accountId)).toEqual(ok)
  const [proof, change, ref] = state.sent[0]!
  expect(proof!.cid).toBe(grant.id)
  expect(proof!.data).toEqual(data)
  expect(ref!.value.capability.toString()).toBe(grant.id)
  expect(base58btc.encode(change!.value.signer)).toBe(WRITER.accountId)
  expect(base58btc.encode(ref!.value.space)).toBe(OWNER.accountId)
})

test('refuses a mismatched capability blob, redirects, non-public hosts, and a removed local signer', async () => {
  const state = fixture()
  const {grant} = await writerGrant()
  state.grant = [grant]
  state.proof = encode({type: 'Capability'})
  const keys = store(WRITER)
  expect((await act('remove', LINK, '', keys, WRITER.accountId)).error).toContain('different signing permission')
  state.hostRead = () => response({type: 'redirect', redirectTarget: `hm://${HOST}-different`})
  expect((await act('remove')).error).not.toBe('')
  state.hostRead = undefined
  state.host.visibility = 2
  expect((await act('remove')).error).toContain('not a live public')
  state.host.visibility = 1
  const ownerKeys = store()
  state.historyRead = () => { removeKey(ownerKeys, OWNER.accountId) }
  expect((await act('remove', LINK, '', ownerKeys)).error).toContain('no longer on this device')
  expect(state.sent).toHaveLength(0)
})

test('reconciles a lost acknowledgement before resending, including on a later explicit Retry', async () => {
  const state = fixture()
  let behind = false
  state.publish = () => {
    state.host.content = [paragraph()]
    behind = true
    throw new Error('Connection lost after the server applied the write')
  }
  state.hostRead = () => behind ? new Response(null, {status: 503}) : undefined
  expect((await act('remove')).error).toContain('has not confirmed')
  behind = false
  expect(await act('remove')).toEqual(ok)
  expect(state.sent).toHaveLength(1)
})

test('a definite refusal does not claim success, and serialized duplicate Add cannot publish twice', async () => {
  const state = fixture([])
  state.publish = () => new Response(null, {status: 403})
  expect((await act('add')).error).toContain('refused the tool change (403)')
  expect(state.host.content).toHaveLength(0)
  state.publish = undefined
  const [first, duplicate] = await Promise.all([act('add'), act('add')])
  expect(first).toEqual(ok)
  expect(duplicate.stale).toBe(true)
  expect(state.sent).toHaveLength(2)
})

test('reuses the Add block ID if the outcome is still unclear on Retry', async () => {
  const state = fixture([])
  state.publish = () => new Response(null, {status: 504})
  expect((await act('add')).error).toContain('has not confirmed')
  state.publish = undefined
  expect(await act('add')).toEqual(ok)
  const id = (index: number) => state.sent[index]![0]!.value.body.ops[1].block.id
  expect(id(1)).toBe(id(0))
  expect(state.host.content).toHaveLength(1)
})

test('does not sign a prepared position that moves a different block', async () => {
  const state = fixture([paragraph()])
  state.prepare = () => {
    const unsigned = encode({
      type: 'Change', genesis: GENESIS, deps: [HEAD],
      body: {ops: [{type: 'MoveBlocks', blocks: ['body0000'], ref: [11, 2, 7]}]},
    })
    return Response.json({json: {unsignedChange: [...unsigned]}, meta: {values: {unsignedChange: [['typed-array', 'Uint8Array']]}}})
  }
  expect((await act('add')).error).toContain('invalid tool insertion position')
  expect(state.sent).toHaveLength(0)
})


test('rejects an edited or recreated listing even when its link is unchanged', async () => {
  const state = fixture([card()])
  const review = reviewFor('remove', LINK)
  state.host.content[0] = {...card(), block: {...card().block, revision: NEXT.toString()}}
  expect((await act('remove', LINK, '', store(), OWNER.accountId, review)).stale).toBe(true)
  const fresh = reviewFor('remove', LINK)
  state.host.generationInfo.generation = '18'
  expect((await act('remove', LINK, '', store(), OWNER.accountId, fresh)).stale).toBe(true)
  expect(state.sent).toHaveLength(0)
})

test('does not lose an unresolved action when a different row is written', async () => {
  const other = `hm://${HOST}/other`
  const state = fixture([card(), card(other, 'other000')])
  const review = reviewFor('remove', LINK)
  state.publish = () => new Response(null, {status: 504})
  expect((await act('remove')).error).toContain('has not confirmed')
  state.publish = undefined
  expect(await act('pin', other, V1)).toEqual(ok)
  // The first publish has now landed. Retry must reconcile without another publish.
  state.host.content.shift()
  expect(await act('remove', LINK, '', store(), OWNER.accountId, review)).toEqual(ok)
  expect(state.sent).toHaveLength(2)
})
