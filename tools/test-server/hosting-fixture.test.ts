import {expect, test} from 'bun:test'
import {type SecretStore} from '../../src/identity'
import {sources as me} from '../../src/me/sources'
import {loadDeclarations} from '../../src/settings/declarations'
import {checkHosting, publishHostingServer, publishPublic, startHosting, stopHosting, updateAppHosting} from '../../src/settings/transport'
import {handle} from './routes'
import {settingsMnemonic, settingsOrigin, settingsOwner} from './settings-fixture'

// No shared ports or simulator. The production signer and loopback HTTP boundary run together.
test('signed server selection and partial RunApp preserve key presence only until StopApp', async () => {
  const loopback = Bun.serve({hostname: '127.0.0.1', port: 0, fetch: handle})
  const server = `http://localhost:${loopback.port}`
  const control = (body: object) => fetch(server + '/hosting-fixture/control', {method: 'POST', body: JSON.stringify(body)})
  const data = new Map<string, string>()
  const store: SecretStore = {get: k => data.get(k) ?? null, set: (k, v) => {data.set(k, v)}, forget: k => {data.delete(k)}}
  const now = Date.now(), hostId = `hm://${settingsOwner}/hosting-fixture`
  const scope = {store, server, account: settingsOwner, hostId, now, isCurrent: () => true}
  const read = () => loadDeclarations(server, hostId)
  try {
    expect((await control({reset: true})).status).toBe(200)
    expect(await (me.meImportIdentity as Function)([settingsMnemonic, 'fixture', now], store)).toMatchObject({ok: true})
    const initial = await read()
    expect(initial.privateFields.map(f => f.name).sort()).toEqual(['apiKey', 'token'])
    const named = '/hosting-fixture/hm/api/apps', alternate = '/hosting-fixture/alternate/hm/api/apps'
    expect(initial.document.metadata.appEnvironmentUrl).toBe(settingsOrigin + named)
    const runtime = {...scope, destination: server + alternate}
    expect(await checkHosting(runtime)).toMatchObject({allowed: true, running: false})
    await publishPublic({...scope, document: initial.document, patch: {region: 'north'}})
    const published = (await read()).document
    expect(published.metadata.publicConfig).toMatchObject({region: 'north'})
    const patch = {apiKey: 'dummy-test-A', token: 'dummy-test-B'}
    await expect(startHosting({...runtime, patch})).rejects.toThrow()
    await publishHostingServer({...scope, document: published, destination: settingsOrigin + alternate})
    expect((await read()).document.metadata.appEnvironmentUrl).toBe(settingsOrigin + alternate)
    await startHosting({...runtime, patch})
    await updateAppHosting({...runtime, patch: {token: 'dummy-test-C'}})
    expect(await checkHosting(runtime)).toMatchObject({running: true, keys: ['apiKey', 'token']})
    expect(await checkHosting({...scope, destination: server + named})).toMatchObject({running: false, keys: []})
    await stopHosting(runtime)
    expect(await checkHosting(runtime)).toMatchObject({running: false, keys: []})
    expect((await control({expect: {runs: 1, updates: 1, stops: 1, publishes: 2, privateConfigKeys: []}})).status).toBe(200)
    // Must supply both fields again after stopping; no previous value can fill the missing key.
    await expect(startHosting({...runtime, patch: {token: 'dummy-test-D'}})).rejects.toThrow()
  } finally {
    await control({reset: true})
    loopback.stop(true)
  }
})
