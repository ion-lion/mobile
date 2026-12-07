import {expect, test} from 'bun:test'
import {CID} from 'multiformats/cid'
import {
  createChange,
  createChangeOps,
  createComment,
  createVersionRef,
  principalFromEd25519,
  verifyBlob,
} from '../../src/crypto/index'
import {strictEncode} from '../../src/crypto/vendor/codecs.js'
import {signerFor, type SecretStore} from '../../src/identity'
import {sources as me} from '../../src/me/sources'
import {loadDeclarations} from '../../src/settings/declarations'
import {getPrivateKeys, publishPublic, runtimeDestination, updatePrivate} from '../../src/settings/transport'
import {handle} from './routes'
import {settingsMnemonic, settingsOrigin, settingsOwner} from './settings-fixture'

const now = Date.parse('2026-01-01T00:00:00Z')
const hostId = (kind: string) => `hm://${settingsOwner}/settings-${kind}`
const control = (server: string, body: object) =>
  fetch(server + '/settings-fixture/control', {method: 'POST', body: JSON.stringify(body)})

async function importOwner() {
  let data: string | null = null
  const store: SecretStore = {get: () => data, set: (_, value) => {data = value}, forget: () => {data = null}}
  const imported = await (me.meImportIdentity as Function)([settingsMnemonic, 'fixture', now], store)
  expect(imported).toEqual({ok: true, error: '', value: settingsOwner})
  return store
}

test('combined Settings fixture verifies signed leaf publishes and status-only private retries', async () => {
  const loopback = Bun.serve({hostname: '127.0.0.1', port: 0, fetch: handle})
  const server = `http://localhost:${loopback.port}`
  const store = await importOwner()
  const scope = {store, server, account: settingsOwner, hostId: hostId('app'), now, isCurrent: () => true}
  try {
    expect((await control(server, {kind: 'app', reset: true, refusePrivate: true})).status).toBe(200)
    const declarations = await loadDeclarations(server, scope.hostId)
    expect(declarations.publicFields.map((f) => f.name)).toEqual(['region'])
    expect(declarations.privateFields.map((f) => f.name)).toEqual(['apiKey'])
    const document = declarations.document
    const owner = signerFor(store, settingsOwner)!
    const signer = {principal: principalFromEd25519(owner.publicKey), sign: async (bytes: Uint8Array) => owner.sign(bytes)}
    const genesis = CID.parse(document.genesis)
    const initial = await fetch(`${server}/ipfs/${genesis}`)
    expect(verifyBlob(new Uint8Array(await initial.arrayBuffer()))).toBe(true)

    // Even the correct signer with a well-formed change and ref may not replace the whole map.
    const change = await createChange(createChangeOps({timestampMs: now, genesisCid: genesis, deps: [genesis], depth: 1,
      ops: [{type: 'SetAttributes', attrs: [{key: ['publicConfig'], value: 'bad replacement'}]}],
    }).unsignedBytes, signer)
    const ref = await createVersionRef({space: settingsOwner, path: document.path, genesis: document.genesis,
      version: change.cid.toString(), generation: 1, timestampMs: now,
    }, signer)
    const wrongLeaf = await fetch(server + '/api/PublishBlobs', {method: 'POST', body: strictEncode({blobs: [
      {cid: change.cid.toString(), data: change.bytes}, ...ref.blobs,
    ]})})
    expect(wrongLeaf.status).toBe(422)
    await publishPublic({...scope, document, patch: {region: 'north'}})
    const saved = (await loadDeclarations(server, scope.hostId)).document
    expect(saved.metadata.publicConfig).toEqual({untouched: 'keep', region: 'north'})
    expect(saved.version).not.toBe(document.version)
    const current = await fetch(`${server}/ipfs/${saved.version}`)
    expect(verifyBlob(new Uint8Array(await current.arrayBuffer()))).toBe(true)

    const advertised = runtimeDestination('app', document)
    expect(advertised).toBe(settingsOrigin + '/settings-fixture/hm/api/apps')
    // The contract uses :4790; this Bun test runs the same router at an unshared ephemeral port.
    const destination = server + new URL(advertised).pathname
    const runtime = {...scope, destination}
    const dummy = 'synthetic-private-patch'
    expect(await getPrivateKeys(runtime)).toEqual([])
    await expect(updatePrivate({...runtime, patch: {apiKey: dummy}})).rejects.toThrow('not confirmed')
    expect(await getPrivateKeys(runtime)).toEqual([])
    expect(await updatePrivate({...runtime, patch: {apiKey: dummy}})).toEqual(['apiKey'])
    expect(await getPrivateKeys(runtime)).toEqual(['apiKey'])
    const counts = await control(server, {kind: 'app', expect: {publishes: 1, privateAttempts: 2, privateWrites: 1, unexpectedActions: 0}})
    expect(counts.status).toBe(200)
    expect((await counts.text()).includes(dummy)).toBe(false)

    const runAction = {type: 'AgentsAction', protocol: 4, signer: signer.principal, account: signer.principal,
      action: {_: 'RunApp', appId: scope.hostId, ts: now}, sig: new Uint8Array(64)}
    runAction.sig = await signer.sign(strictEncode(runAction))
    const run = await fetch(destination + '/message', {method: 'POST', headers: {'Content-Type': 'application/cbor'},
      body: strictEncode(runAction)})
    expect(run.status).toBe(422)
    expect((await control(server, {kind: 'app', expect: {publishes: 1, privateAttempts: 2, privateWrites: 1, unexpectedActions: 1}})).status).toBe(200)
  } finally {
    await control(server, {kind: 'app', reset: true})
    loopback.stop(true)
  }
})

test('combined router reserves fixture IDs on both loopback names without hiding the reader fixture', async () => {
  for (const host of ['localhost', '127.0.0.1']) {
    const server = `http://${host}:4790`
    const declarations = await handle(new Request(`${server}/api/Resource?id=${encodeURIComponent(hostId('agent'))}`))
    expect(await declarations.json()).toMatchObject({json: {document: {metadata: {type: 'hm://hyper.media/agent'}}}})
    const unknown = await handle(new Request(`${server}/api/unhandled?id=${encodeURIComponent(hostId('unknown'))}`))
    expect(unknown.status).toBe(404)
    const forbidden = await handle(new Request(`${server}/api/PublishBlobs?id=${encodeURIComponent(hostId('app'))}`, {method: 'POST'}))
    expect(forbidden.status).toBe(405)
  }
  const read = await handle(new Request('http://localhost:4790/api/Resource?id=hm://z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53'))
  expect(await read.json()).toMatchObject({json: {document: {metadata: {name: 'Hypermedia'}}}})
})


test('localhost publish still handles saved-comment replies but never falls back for the Settings space', async () => {
  const store = await importOwner()
  const owner = signerFor(store, settingsOwner)!
  const signer = {principal: principalFromEd25519(owner.publicKey), sign: async (bytes: Uint8Array) => owner.sign(bytes)}
  const version = 'bafyreigdr56o6vhyt6wveb4bdnadzbfcs7hjymr4gsgbk6dpodkn7xk5ku'
  async function replyAsTo(uid: string) {
    const body = await createComment({
      timestampMs: now, docId: {uid, path: ['bookmark-discussion']}, docVersion: version,
      replyCommentVersion: 'bafyreifzfjxxmf4t5crvuvkpufpm4argcbv6wmjheun6xqojfukhbrwltq',
      rootReplyCommentVersion: version,
      content: [{block: {id: 'text', type: 'Paragraph', text: 'Local fixture reply.'}}],
    }, signer)
    return handle(new Request(settingsOrigin + '/api/PublishBlobs', {method: 'POST', body: strictEncode(body)}))
  }
  expect((await replyAsTo('z6MkfzKMhF9k1oPaQsShWAg8xJzbWf5kaZgn1MkeZvhcAsmB')).status).toBe(200)
  expect((await replyAsTo(settingsOwner)).status).toBe(422)
})
