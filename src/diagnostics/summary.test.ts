import {expect, test} from 'bun:test'
import {appDiagnosticRows, copyDiagnostics, createDiagnosticHistory, formatDiagnostics} from './summary'

test('copies fixed fields in order, using effective service hostnames only', () => {
  const history = createDiagnosticHistory()
  history.record('screen-unexpected')
  expect(formatDiagnostics({
    version: '1.2.3', build: '452', phoneModel: 'iPhone17,3', iosVersion: '26.1',
    seedServer: 'https://key:secret@SEED.example:8443/private?token=secret#bookmark',
    agentServer: 'https://agent.current.example/path',
    notificationServer: 'http://[::1]:8080/push',
  }, history.read)).toBe([
    'Version: 1.2.3', 'Build: 452', 'Seed server: seed.example', 'Agent server: agent.current.example',
    'Notification server: [::1]', 'Phone model: iPhone17,3', 'iOS version: 26.1',
    'Recent errors:', '- Screen: unexpected error',
  ].join('\n'))
})

test('unavailable facts and unsafe input never serialize arbitrary text', () => {
  const history = createDiagnosticHistory()
  const secret = 'z6MkSecretIdentity'
  history.record(secret as never)
  expect(appDiagnosticRows({seedServer: '', agentServer: 'file://machine', notificationServer: 'not a URL'})).toEqual({
    Version: 'Unavailable', Build: 'Unavailable', 'Seed server': 'Not configured',
    'Agent server': 'Unavailable', 'Notification server': 'Unavailable',
  })
  const summary = formatDiagnostics({phoneModel: `iPhone ${secret}`, iosVersion: `26.1\n${secret}`, build: secret}, history.read)
  expect(summary).not.toContain(secret)
  expect(summary).toContain('Phone model: Unavailable')
  expect(summary).toEndWith('Recent errors:\n- App: unknown error')
  expect(formatDiagnostics({}, () => [secret as never])).toEndWith('Recent errors:\n- App: unknown error')
})

test('history is process-local, newest first, capped at ten, and handles empty or unavailable', () => {
  const history = createDiagnosticHistory()
  expect(formatDiagnostics({}, history.read)).toEndWith('Recent errors:\nNo recent errors')
  history.record('clipboard-write')
  for (let i = 0; i < 9; i++) history.record('screen-unexpected')
  history.record('app-unexpected')
  expect(history.read()).toEqual(['app-unexpected', ...Array(9).fill('screen-unexpected')])
  expect(createDiagnosticHistory().read()).toEqual([])
  expect(formatDiagnostics({}, () => {throw new Error('private raw error')})).toEndWith('Recent errors:\nUnavailable')
})

test('clipboard success requires explicit write confirmation; failure can be retried', async () => {
  expect(await copyDiagnostics('safe text', async () => {throw new Error('unavailable')})).toBe(false)
  expect(await copyDiagnostics('safe text', async () => false)).toBe(false)
  expect(await copyDiagnostics('safe text', async (text) => text === 'safe text')).toBe(true)
})
