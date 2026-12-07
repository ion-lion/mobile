import {expect, test} from 'bun:test'
import {encode} from '../../src/crypto/cbor'
import {keyPairFromMnemonic, keyPairFromPrivateKey} from '../../src/crypto/primitives'
import {saveKey, type SecretStore} from '../../src/identity/index'
import {api, siteConfig} from '../../src/read/client'
import {loadDoc} from '../../src/read/load'
import {loadToolContext} from '../../src/read/tool-context'
import {checkToolCreation, publishTool} from '../../src/read/tool-publish'
import {handle} from './routes'

test('localhost tool publishing confirms the signed resource and any host Card without changing other fixtures', async () => {
  const server = Bun.serve({hostname: '127.0.0.1', port: 0, fetch: handle})
  const origin = `http://localhost:${server.port}`
  const control = async (path: string, body = {}) => {
    const response = await fetch(`http://127.0.0.1:${server.port}/create-tool-fixture/${path}`, {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
    })
    expect(response.status).toBe(200)
    return response.json()
  }
  const signer = keyPairFromMnemonic(`${'abandon '.repeat(11)}about`)
  const uid = signer.accountId
  const root = `hm://${uid}`
  const now = Date.UTC(2026, 0, 1)
  const keys = new Map<string, string>()
  const store: SecretStore = {
    get: key => keys.get(key) ?? null,
    set: (key, value) => { keys.set(key, value) },
    forget: key => { keys.delete(key) },
  }
  saveKey(store, signer, 'Fixture owner', now)
  try {
    await control('reset')
    const {registeredAccountUid} = await siteConfig(origin)
    expect(registeredAccountUid).toBe('z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53')
    expect(await api(origin, 'Account', {id: registeredAccountUid})).toMatchObject({metadata: {name: 'Hypermedia'}})
    expect(await api(origin, 'Account', {id: uid})).toMatchObject({metadata: {name: 'Tool Fixture Owner'}})
    const originalReply = await fetch(`${origin}/api/PublishBlobs`, {method: 'POST', body: encode({blobs: [{data: encode({path: '/wrong-thread'})}]})})
    expect(originalReply.status).toBe(422)
    expect(await originalReply.json()).toEqual({error: 'Reply was not addressed to the saved comment'})

    const reader = keyPairFromPrivateKey(new Uint8Array(32).fill(7))
    saveKey(store, reader, 'Fixture reader', now)
    const existingApp = 'hm://z6MkfzKMhF9k1oPaQsShWAg8xJzbWf5kaZgn1MkeZvhcAsmB/bookmark-app'
    expect(await loadToolContext(origin, existingApp, 'app')).toMatchObject({verified: true, tools: [{name: 'Forecast tool'}]})
    await expect(checkToolCreation(origin, `${root}/tool-app`, reader.accountId, 'app', store)).rejects.toThrow('cannot write here')

    const successful: string[] = []
    for (const [path, kind] of [['', 'space'], ['/tool-app', 'app'], ['/tool-agent', 'agent']]) {
      const parent = root + path
      expect(await loadDoc(origin, parent.slice(5))).toMatchObject({toolKind: kind!, toolAddress: parent, error: ''})
      const parentBefore = (await api(origin, 'Resource', {id: parent})).document
      const publish = (name: string) => publishTool(origin, parent, uid, kind!, name, 'A synthetic tool.', now, store)
      await checkToolCreation(origin, parent, uid, kind!, store)
      await expect(publish('Taken Tool')).rejects.toThrow('That name is taken')
      expect(await control('state')).toEqual({attempts: successful.length, published: successful})
      const child = await publish('Demo Tool')
      expect(child).toBe(`${parent}/demo-tool`)
      successful.push(child)
      expect(await api(origin, 'Resource', {id: child})).toMatchObject({type: 'document', document: {metadata: {
        type: 'hm://hyper.media/tool', name: 'Demo Tool', summary: 'A synthetic tool.',
      }}})
      expect(await loadToolContext(origin, child, 'tool')).toMatchObject({standalone: !path})
      const parentAfter = (await api(origin, 'Resource', {id: parent})).document
      if (path) {
        expect(parentAfter.content[0].block).toMatchObject({type: 'Embed', link: child, attributes: {view: 'Card'}})
        expect(parentAfter.content.slice(1)).toEqual(parentBefore.content)
        expect(await loadToolContext(origin, parent, kind!)).toMatchObject({verified: true, tools: [{name: 'Demo Tool'}]})
      } else expect(parentAfter).toEqual(parentBefore)
      await expect(publish('Demo Tool')).rejects.toThrow('That name is taken')
    }
    expect(await control('state')).toEqual({attempts: 3, published: successful})

    const host = `${root}/tool-app`
    const beforeFailure = await api(origin, 'Resource', {id: host})
    await expect(publishTool(origin, host, uid, 'app', 'Fail Tool', 'Refused.', now, store)).rejects.toThrow('HTTP 503')
    expect(await api(origin, 'Resource', {id: `${host}/fail-tool`})).toEqual({type: 'not-found'})
    expect(await api(origin, 'Resource', {id: host})).toEqual(beforeFailure)
    expect(await control('state')).toEqual({attempts: 4, published: successful})
    expect(await control('reset', {scenario: 'failure'})).toEqual({attempts: 0, published: []})
    await expect(publishTool(origin, root, uid, 'space', 'Demo Tool', 'Refused.', now, store)).rejects.toThrow('HTTP 503')
    expect(await api(origin, 'Resource', {id: successful[0]})).toEqual({type: 'not-found'})
    expect(await control('state')).toEqual({attempts: 1, published: []})
  } finally {
    try { await control('reset') } finally { server.stop(true) }
  }
})
