import assert from 'node:assert/strict'
import {base58btc} from 'multiformats/bases/base58'
import {cidFromBytes, createHomePublishBlobs, keyPairFromMnemonic, signerFromKeyPair, verifyBlob} from '../../src/crypto/index.ts'
import {decode} from '../../src/crypto/cbor.ts'
import {directoryPage} from './directory-pages.ts'

// Public BIP39 test vector; never use it outside this disposable fixture.
export const phrase = 'legal winner thank year wave sausage worth useful legal winner thank yellow'
export const homeName = 'Navigation fixture'
export const guideName = 'Field Guide'
export const body = [{block: {id: 'body0001', type: 'Paragraph', text: 'Keep this Home body.'}, children: []}]

// Enough Seed wire protocol to drive real reads, directory search, signed Save, and read-back.
// It is deliberately not a daemon implementation: only the Home settings operations are accepted.
export async function createSpaceSettingsFixture() {
  const pair = keyPairFromMnemonic(phrase)
  const uid = pair.accountId
  const homeRef = `hm://${uid}`
  const guideRef = `${homeRef}/guide`
  const initialMetadata = {name: homeName, summary: 'Keep this Home summary.'}
  const initial = await createHomePublishBlobs({account: uid, timestampMs: 1700000000000, ops: [
    {type: 'SetAttributes', attrs: Object.entries(initialMetadata).map(([key, value]) => ({key: [key], value}))},
    {type: 'ReplaceBlock', block: body[0].block},
    {type: 'MoveBlocks', parent: '', blocks: ['body0001']},
  ]}, signerFromKeyPair(pair))
  const genesis = String(initial.genesis)
  const home = {account: uid, path: '', visibility: 'PUBLIC', genesis, version: String(initial.changeCid),
    generationInfo: {generation: initial.generation}, metadata: {...initialMetadata}, authors: [uid], content: body}
  const guide = {account: uid, path: '/guide', visibility: 'PUBLIC', metadata: {name: guideName},
    authors: [uid], content: [{block: {id: 'guide001', type: 'Paragraph', text: 'Read the field guide.'}, children: []}]}
  const changes = [{id: genesis, deps: []}, {id: home.version, deps: [genesis]}]
  const initialVersion = home.version
  const rows = new Map([[uid, [{path: ['guide'], metadata: guide.metadata}]]])
  const fixture = {writes: 0, accepted: 0, failNextSave: true, home, uid, guideRef, initialVersion}
  const json = (value, status = 200) => Response.json(value, {status})
  const envelope = value => json({json: value})
  const linkFields = ['contentWidth', 'showOutline', 'theme/headerLayout']
  const generalFields = ['showConversations', 'showActivity', 'showDocumentBrowser', 'showCollectionControls']
  const publish = async request => {
    fixture.writes++
    assert.equal(request.headers.get('content-type'), 'application/cbor')
    const {blobs} = decode(new Uint8Array(await request.arrayBuffer()))
    assert.equal(blobs.length, 2, 'A settings update must send only one Change and one Ref')
    const signed = blobs.map(({data, cid: statedCid}) => {
      const cid = String(cidFromBytes(data))
      if (statedCid != null) assert.equal(cid, statedCid)
      assert.ok(verifyBlob(data), 'Invalid blob signature')
      const value = decode(data)
      assert.equal(base58btc.encode(value.signer), uid, 'Only the fixture owner can edit Home')
      return {cid, value}
    })
    const change = signed.find(({value}) => value.type === 'Change')
    const ref = signed.find(({value}) => value.type === 'Ref')?.value
    assert.ok(change && ref)
    assert.equal(String(change.value.genesis), genesis)
    assert.deepEqual(change.value.deps.map(String), [home.version])
    assert.equal(String(ref.genesisBlob), genesis)
    assert.deepEqual(ref.heads.map(String), [change.cid])
    assert.equal(ref.generation, initial.generation)
    assert.ok(!ref.path && !ref.space, 'Only the fixture owner’s Home is writable')

    const draft = structuredClone(home)
    const original = draft.detachedBlocks?.navigation
    let group = original?.block
    let order = original?.children.map(({block}) => block.id) ?? []
    const blocks = new Map(original?.children.map(({block}) => [block.id, block]))
    for (const op of change.value.body.ops) {
      switch (op.type) {
        case 'SetAttributes':
          for (const {key, value} of op.attrs) {
            assert.ok([...linkFields, ...generalFields].includes(key.join('/')), `Unexpected attribute: ${key}`)
            if (key.length === 1) draft.metadata[key[0]] = value
            else (draft.metadata.theme ??= {}).headerLayout = value
          }
          break
        case 'ReplaceBlock':
          if (op.block.id === 'navigation' && op.block.type === 'Group') group = op.block
          else {
            assert.equal(op.block.type, 'Link')
            assert.notEqual(op.block.id, 'body0001')
            blocks.set(op.block.id, op.block)
          }
          break
        case 'MoveBlocks':
          assert.equal(op.parent, 'navigation', 'Do not write navigation into the Home body')
          order = [...op.blocks]
          break
        case 'DeleteBlocks':
          assert.ok(op.blocks.every(id => blocks.has(id)), 'Only existing navigation links can be deleted')
          for (const id of op.blocks) blocks.delete(id)
          order = order.filter(id => blocks.has(id))
          break
        default: assert.fail(`Unexpected operation: ${op.type}`)
      }
    }
    assert.equal(new Set(order).size, order.length)
    assert.equal(order.length, blocks.size)
    assert.ok(order.every(id => blocks.has(id)))
    if (group) draft.detachedBlocks = {navigation: {block: group, children: order.map(id => ({block: blocks.get(id), children: []}))}}
    if (fixture.failNextSave) {
      fixture.failNextSave = false
      return json({error: 'Injected fixture outage'}, 503)
    }
    changes.push({id: change.cid, deps: [home.version]})
    Object.assign(home, draft, {version: change.cid})
    fixture.accepted++
    return envelope({})
  }
  async function handle(request) {
    const url = new URL(request.url)
    const id = url.searchParams.get('id')
    try {
      if (request.method === 'POST' && url.pathname === '/api/PublishBlobs') return await publish(request)
      if (request.method === 'POST' && url.pathname === '/api/QueryDocuments') return json(await directoryPage(request, rows))
      if (request.method !== 'GET') return json({error: 'Read method expected'}, 405)
      switch (url.pathname) {
        case '/hm/api/config': return json({registeredAccountUid: uid})
        case '/api/Query': {
          const [include] = JSON.parse(url.searchParams.get('includes') || '[]')
          if (include?.space === uid && include.mode === 'Children') return envelope({results: include.path === ''
            ? [{id: {uid, path: ['guide']}, metadata: guide.metadata, authors: [uid]}] : []})
          break
        }
        case '/api/Account':
          if (id === uid) return envelope({metadata: home.metadata})
          break
        case '/api/Resource':
        case '/api/ResourceMetadata': {
          const document = id === guideRef ? guide : (id === homeRef || id === `${homeRef}/`) ? home : undefined
          if (document) return envelope(url.pathname === '/api/Resource' ? {type: 'document', document} : {metadata: document.metadata})
          break
        }
        case '/api/ListChanges':
          if (url.searchParams.get('targetId') === homeRef) return envelope({latestVersion: home.version, changes})
          break
        case '/api/InteractionSummary': return envelope({citations: 0, comments: 0, changes: 0, children: 0, authorUids: [], blocks: {}})
        case '/api/ListComments': return envelope({comments: [], authors: {}})
      }
      return json({error: 'Unknown fixture route'}, 404)
    } catch (error) {
      console.error('Fixture rejected request:', error)
      return json({error: String(error)}, 400)
    }
  }
  return Object.assign(fixture, {handle})
}
