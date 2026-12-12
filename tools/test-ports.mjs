#!/usr/bin/env bun
// Runs `bun exact.mjs test …` on fixture ports of its own, so several Contract test runs (web or a simulator each) can
// run on one machine at once.
//
//   bun tools/test-ports.mjs web                                    every test file, on a free block of ports
//   EXACT_FIXTURE_PORT_BASE=4800 bun tools/test-ports.mjs ios --sim <udid> 'read*.test.contract' agents.test.contract
//
// The fixtures have five fixed ports: the combined test server (4790), READ15's two sites (4791, 4792) and the mock
// agents servers (3068 and 3069). A run takes a block of ports from a base on a grid of ten (4800, 4810 …):
// EXACT_FIXTURE_PORT_BASE, else the first free block from 4800. It holds the block until it exits by listening on the block's claim port (base + 9), so two
// runs started at once never share a block, whichever worktree they run in, and a run that dies frees it at once.
// The app is built with that run's origins (app.ts's SEED_TEST_SERVER and SEED_AGENTS_MOCK settings), the test server
// listens there (Exact passes it PORT and the settings), and the test files Exact would run are copied to
// .exact/fixture-ports/<base>/ with their loopback URLs moved to the same ports. Base 4790 is the fixed ports: the
// files run as written. Every other argument passes through unchanged.
//
// Two runs in one checkout would share its build output (target/), so give each concurrent run its own clone.
import {spawnSync} from 'node:child_process'
import {existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs'
import {createServer} from 'node:net'
import {basename, dirname, relative, resolve} from 'node:path'

const app = resolve(import.meta.dir, '..')
/** The fixtures' fixed ports, in the order a run's block assigns them: base, base + 1, base + 2, base + 3, base + 4. */
export const FIXED_PORTS = [4790, 4791, 4792, 3068, 3069]
/** The port in a block that its holder listens on for as long as it runs. */
export const CLAIM_OFFSET = 9
/** Blocks sit on a grid of this many ports (4790, 4800, 4810 …), so two blocks never share a port. */
export const BLOCK = 10

/** Refuses a base off the grid: blocks at 4800 and 4801 would share three fixture ports under different claims. */
export function checkBase(base) {
  if (!Number.isInteger(base) || base < 1024 || base > 65535 - CLAIM_OFFSET || base % BLOCK !== 0)
    throw new Error(`test-ports: a port base must be a multiple of ${BLOCK} from 1030 to ${65530 - BLOCK}, such as 4800, not ${base}`)
  return base
}

/** A listener on 127.0.0.1:`port`, or null when something already listens there. */
const listen = (port) =>
  new Promise((done) => {
    const server = createServer()
    server.once('error', () => done(null))
    server.listen(port, '127.0.0.1', () => done(server))
  })

/**
 * Claims the block at `base` for this process: listens on its claim port and checks that its four fixture ports are
 * free. Returns the claim (close it to give the block back; the process exiting does too), or null when the block is
 * taken.
 */
export async function claimBlock(base) {
  checkBase(base)
  const claim = await listen(base + CLAIM_OFFSET)
  if (!claim) return null
  const probes = await Promise.all([0, 1, 2, 3, 4].map((i) => listen(base + i)))
  for (const p of probes) p?.close()
  if (probes.every(Boolean)) return claim
  claim.close()
  return null
}

/** The first block from `start`, in steps of ten, that this process could claim, and its claim. */
export async function claimFreeBlock(start = 4800, end = 5800) {
  for (let base = checkBase(start); base < end; base += BLOCK) {
    const claim = await claimBlock(base)
    if (claim) return {base, claim}
  }
  throw new Error(`test-ports: no free block of ports in ${start}–${end - 1}`)
}

/** The block at `base`, waiting (up to `ms`) while another run holds it. */
async function claimGivenBlock(base, ms = 20 * 60_000) {
  for (let waited = 0, said = false; ; waited += 2000) {
    const claim = await claimBlock(base)
    if (claim) return claim
    if (waited >= ms) throw new Error(`test-ports: the ports from ${base} are still in use after ${ms / 60_000} min`)
    if (!said) console.error(`test-ports: the ports from ${base} are in use (another run?); waiting for them`)
    said = true
    await Bun.sleep(2000)
  }
}

/** The test files an app directory runs when none is named, in Exact's order: app.test.contract, then the rest. */
export function authoredTests(dir) {
  const others = readdirSync(dir).filter((n) => n.endsWith('.test.contract') && n !== 'app.test.contract').sort()
  return [...(existsSync(resolve(dir, 'app.test.contract')) ? ['app.test.contract'] : []), ...others].map((n) => resolve(dir, n))
}

/**
 * Splits `exact.mjs test` arguments into the test files Exact would run and everything else, by Exact's own rules
 * (scripts/app-cli.mjs): `--test <file>`, an argument ending in `.contract`, or one with a `*` (a glob from `cwd`,
 * sorted) selects files; with none selected, `authoredTests(dir)`.
 */
export function selectTests(args, cwd = process.cwd(), dir = app) {
  const rest = [...args]
  const tests = []
  for (let i = 0; i < rest.length; ) {
    const named = rest[i] === '--test' ? rest.splice(i, 2)[1] : /\.contract$|\*/.test(rest[i]) ? rest.splice(i, 1)[0] : (i++, null)
    if (named == null) continue
    const found = named.includes('*')
      ? [...new Bun.Glob(named).scanSync({cwd, absolute: true})].sort()
      : [[resolve(cwd, named), resolve(dir, named)].find((p) => existsSync(p)) ?? resolve(cwd, named)]
    if (!found.length) throw new Error(`test-ports: no test file matches ${named}`)
    tests.push(...found)
  }
  return {tests: tests.length ? tests : authoredTests(dir), rest}
}

/** `text` with every loopback URL on a fixed fixture port moved to the run's block at `base`. */
export function movePorts(text, base) {
  // The port follows a colon, or its percent-encoding inside an encoded route (`/d/http%3A%2F%2Flocalhost%3A4790…`).
  return text.replace(/((?:127\.0\.0\.1|localhost|\[::1\])(?::|%3A))(4790|4791|4792|3068|3069)\b/gi, (_, host, port) =>
    `${host}${base + FIXED_PORTS.indexOf(Number(port))}`,
  )
}

if (import.meta.main) {
  const said = process.env.EXACT_FIXTURE_PORT_BASE
  const given = said ? checkBase(Number(said)) : null
  const fixed = given === FIXED_PORTS[0]
  let args = process.argv.slice(2)
  let base = FIXED_PORTS[0]
  if (!fixed) {
    // Held until this process exits: the run's build, its fixtures and its tests all happen under it.
    base = given ?? (await claimFreeBlock()).base
    if (given) await claimGivenBlock(given)
    const out = resolve(app, '.exact/fixture-ports', String(base))
    const [host, ...more] = args
    const {tests, rest} = selectTests(more)
    const copies = tests.map((source) => {
      const inside = relative(app, source)
      const copy = resolve(out, inside.startsWith('..') ? `outside/${basename(source)}` : inside)
      mkdirSync(dirname(copy), {recursive: true})
      writeFileSync(copy, movePorts(readFileSync(source, 'utf8'), base))
      return copy
    })
    args = [host, ...rest, ...copies]
  }
  const env = {...process.env}
  if (!fixed) {
    env.SEED_TEST_SERVER = `http://127.0.0.1:${base}`
    env.SEED_AGENTS_MOCK = `http://127.0.0.1:${base + 3}`
    env.SEED_AGENTS_MOCK_ALT = `http://127.0.0.1:${base + 4}`
  }
  console.error(`test-ports: fixtures on ${base}–${base + 4}${fixed ? ' (the fixed ports)' : ''}`)
  const run = spawnSync(process.execPath, [resolve(app, 'exact.mjs'), 'test', ...args], {cwd: app, env, stdio: 'inherit'})
  process.exit(run.status ?? 1)
}
