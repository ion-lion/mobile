import {afterEach, expect, spyOn, test} from 'bun:test'
import {readAppRuntime} from '../app-runtime'
const uid = 'z6MkfzKMhF9k1oPaQsShWAg8xJzbWf5kaZgn1MkeZvhcAsmB'
const ref = `${uid}/apps/weather`
const appId = `hm://${ref}`
const environment = 'https://runs.example:8443'
const server = 'runs.example:8443'
const list = (...apps: unknown[]) => Response.json({apps})
const network = () => spyOn(globalThis, 'fetch')
afterEach(() => network().mockRestore())

test('uses one anonymous, read-only request for the matching runtime; returns only confirmed missing names', async () => {
  const fetch = network().mockResolvedValue(
    list(
      {appId: `hm://${ref}-other`, privateConfigKeys: ['TOKEN']},
      {
        appId,
        privateConfigKeys: ['SET', 'do-not-echo-server-data'],
        privateConfig: {TOKEN: 'never-expose-this'},
        startedBy: 'also-not-in-the-result',
        error: 'nor-this',
      },
    ),
  )
  expect(
    await readAppRuntime([
      appId,
      `${environment}/hm/api/agents/?token=discard#discard`,
      ['UNITS', 'UNITS'],
      ['SET', 'TOKEN', 'UNITS'],
      7,
    ]),
  ).toEqual({status: 'Running', server, missingNames: ['UNITS', 'TOKEN']})
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(fetch).toHaveBeenCalledWith(`${environment}/hm/api/apps`, {
    method: 'GET',
    headers: {Accept: 'application/json'},
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
    exactTimeout: 8_000,
  })
})

test('a confirmed unconfigured runtime makes no network request', async () => {
  const fetch = network()
  expect(await readAppRuntime([ref, '', ['UNITS'], ['TOKEN'], 0])).toEqual({
    status: 'Not running',
    server: '',
    missingNames: ['UNITS'],
  })
  expect(fetch).not.toHaveBeenCalled()
})

test('a valid complete list without the exact app confirms Not running; refresh reads again', async () => {
  const fetch = network()
    .mockResolvedValueOnce(list({appId: `hm://${ref}/another`, privateConfigKeys: []}))
    .mockResolvedValueOnce(list({appId, privateConfigKeys: []}))
  expect(await readAppRuntime([ref, environment, [], ['TOKEN'], 0])).toEqual({
    status: 'Not running',
    server,
    missingNames: [],
  })
  expect(await readAppRuntime([ref, environment, [], ['TOKEN'], 1])).toEqual({
    status: 'Running',
    server,
    missingNames: ['TOKEN'],
  })
  expect(fetch).toHaveBeenCalledTimes(2)
})

test('matches the desktop wire ID without escaping a decoded app ref', async () => {
  network().mockResolvedValue(list({appId: `hm://${ref} forecast`, privateConfigKeys: []}))
  expect(await readAppRuntime([`${ref} forecast`, `${environment}/hm/api/apps/`, [], [], 0])).toEqual({
    status: 'Running',
    server,
    missingNames: [],
  })
})

test.each(['not a URL', 'ftp://runs.example/', 'https://user:secret@runs.example/', ' '])(
  'does not send an invalid, unsupported or credential-bearing URL (%s)',
  async (url) => {
    const fetch = network()
    expect(await readAppRuntime([ref, url, [], ['TOKEN'], 0])).toEqual({
      status: 'Not reachable',
      server: '',
      missingNames: [],
    })
    expect(fetch).not.toHaveBeenCalled()
  },
)

test.each([401, 403, 404, 429, 500, 503])('unusable HTTP %i is never evidence of a stopped runtime', async (status) => {
  network().mockResolvedValue(Response.json({apps: []}, {status}))
  expect(await readAppRuntime([ref, environment, [], ['TOKEN'], 0])).toEqual({
    status: 'Not reachable',
    server,
    missingNames: [],
  })
})

test.each([
  () => new Response('<html>not the runtime</html>'),
  () => Response.json({run: null}),
  () => list({run: {appId}}),
  () => list({appId: 'not an app ID'}),
  () => list({appId}, {appId}),
])('unrecognized or ambiguous wire responses do not prove either runtime state', async (response) => {
  network().mockResolvedValue(response())
  expect(await readAppRuntime([ref, environment, [], ['TOKEN'], 0])).toEqual({
    status: 'Not reachable',
    server,
    missingNames: [],
  })
})

test.each(['TimeoutError', 'NetworkError'])(
  'transport failure (%s) does not mark the runtime stopped',
  async (name) => {
    network().mockRejectedValue(new DOMException('raw server error is not UI copy', name))
    expect(await readAppRuntime([ref, environment, ['UNITS'], ['TOKEN'], 0])).toEqual({
      status: 'Not reachable',
      server,
      missingNames: ['UNITS'],
    })
  },
)

test.each([undefined, null, {}, ['SET', null], ['']])(
  'uncertain private config keys do not prove missing private config',
  async (keys) => {
    network().mockResolvedValue(list({appId, privateConfigKeys: keys}))
    expect(await readAppRuntime([ref, environment, [], ['TOKEN'], 0])).toEqual({
      status: 'Running',
      server,
      missingNames: [],
    })
  },
)
