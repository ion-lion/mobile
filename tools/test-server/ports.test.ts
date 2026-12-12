import {expect, test} from 'bun:test'
import {mkdtempSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {claimBlock, claimFreeBlock, movePorts, selectTests} from '../test-ports.mjs'

// tools/test-ports.mjs moves a test file to its run's block of five ports; nothing else in the file changes.
test("loopback URLs on fixture ports move to the run's block, in order, and nothing else moves", () => {
  const file = [
    'type "me-server-input" "http://localhost:4790"',
    'fail fetch "http://127.0.0.1:4790/api/Resource?"',
    'type "site-url" "http://127.0.0.1:4791/hm/x" and HTTP://127.0.0.1:4792/y',
    'expect state agentServer == "http://127.0.0.1:3068"',
    'expect state agentsTarget == "http://127.0.0.1:3069"',
    'at "/d/http%3A%2F%2Flocalhost%3A4790%2Fhm%2Fx"',
    'keep http://localhost:11434/v1, https://hyper.media:4790 and 47901',
  ].join('\n')
  expect(movePorts(file, 4800)).toBe(
    [
      'type "me-server-input" "http://localhost:4800"',
      'fail fetch "http://127.0.0.1:4800/api/Resource?"',
      'type "site-url" "http://127.0.0.1:4801/hm/x" and HTTP://127.0.0.1:4802/y',
      'expect state agentServer == "http://127.0.0.1:4803"',
      'expect state agentsTarget == "http://127.0.0.1:4804"',
      'at "/d/http%3A%2F%2Flocalhost%3A4800%2Fhm%2Fx"',
      'keep http://localhost:11434/v1, https://hyper.media:4790 and 47901',
    ].join('\n'),
  )
})

// Ion's review of #50: two runs started at once, in separate processes, both chose 4800–4804. A run now holds its
// block until it exits, so a second run started meanwhile takes the next one.
test('runs started at once in separate processes claim different blocks, and a block frees when its run exits', async () => {
  const start = 24000 + 10 * Math.floor(Math.random() * 200)
  const runner = `const {claimFreeBlock} = await import(${JSON.stringify(resolve(import.meta.dir, '../test-ports.mjs'))});
    const {base} = await claimFreeBlock(${start}, ${start + 100}); console.log(base); await Bun.sleep(1500); process.exit(0)`
  const runs = [0, 1].map(() => Bun.spawn([process.execPath, '-e', runner], {stdout: 'pipe', stderr: 'inherit'}))
  const bases = await Promise.all(runs.map(async (r) => Number((await new Response(r.stdout).text()).trim())))
  await Promise.all(runs.map((r) => r.exited))
  expect(bases.every((b) => b >= start && b < start + 100)).toBe(true)
  expect(bases[0]).not.toBe(bases[1])
  const again = await claimBlock(Math.min(...bases))
  expect(again).not.toBeNull()
  again!.close()
})

test('a block this process holds is not claimed again until it is given back', async () => {
  const start = 26000 + 10 * Math.floor(Math.random() * 200)
  const first = await claimFreeBlock(start, start + 100)
  const second = await claimFreeBlock(start, start + 100)
  expect(second.base).toBe(first.base + 10)
  first.claim.close()
  second.claim.close()
})

// Ion's review of 144abc4: claimBlock(32000) and claimBlock(32001) both succeeded while sharing ports 32001–32003.
// Bases sit on a grid of ten, so two blocks never overlap; one off the grid is refused, from code and from the env.
test('a base off the grid of ten is refused, so overlapping blocks cannot both be claimed', async () => {
  const base = 32000 + 10 * Math.floor(Math.random() * 200)
  const held = await claimBlock(base)
  expect(held).not.toBeNull()
  for (const overlapping of [base + 1, base + 3, base - 7]) await expect(claimBlock(overlapping)).rejects.toThrow('a multiple of 10')
  const next = await claimBlock(base + 10)
  expect(next).not.toBeNull()
  next!.close()
  held!.close()
  const run = Bun.spawnSync([process.execPath, resolve(import.meta.dir, '../test-ports.mjs'), 'web'], {
    env: {...process.env, EXACT_FIXTURE_PORT_BASE: String(base + 1)},
    stderr: 'pipe',
  })
  expect(run.exitCode).not.toBe(0)
  expect(run.stderr.toString()).toContain(`a multiple of 10 from 1030 to 65520, such as 4800, not ${base + 1}`)
})

// The wrapper rewrites exactly the files `exact.mjs test` would run for the same arguments.
function fixtureApp() {
  const dir = mkdtempSync(join(tmpdir(), 'test-ports-'))
  for (const name of ['b.test.contract', 'app.test.contract', 'read.test.contract', 'read15.test.contract', 'notes.txt'])
    writeFileSync(join(dir, name), '')
  return dir
}

test('with no selector, the app test file first and then every other test file, as Exact discovers them', () => {
  const dir = fixtureApp()
  expect(selectTests(['--sim', 'X'], dir, dir)).toEqual({
    tests: ['app.test.contract', 'b.test.contract', 'read.test.contract', 'read15.test.contract'].map((n) => join(dir, n)),
    rest: ['--sim', 'X'],
  })
})

test('named files, --test and globs select those files, sorted per glob, and other arguments pass through', () => {
  const dir = fixtureApp()
  expect(selectTests(['b.test.contract', '--sim', 'X', '--test', 'app.test.contract'], dir, dir)).toEqual({
    tests: [join(dir, 'b.test.contract'), join(dir, 'app.test.contract')],
    rest: ['--sim', 'X'],
  })
  expect(selectTests(['read*.test.contract'], dir, dir).tests).toEqual([join(dir, 'read.test.contract'), join(dir, 'read15.test.contract')])
  expect(() => selectTests(['zz*.test.contract'], dir, dir)).toThrow('no test file matches zz*.test.contract')
})
