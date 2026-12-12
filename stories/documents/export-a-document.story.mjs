// US-DOC-07. In a dedicated clean checkout (directory named mobile), apply the
// test-only native overlay before building for the assigned iOS simulator:
//   git apply stories/documents/export-completion-gate.patch
// Build/install with seed-exact build for your slot, then reverse the overlay in
// the source tree with git apply -R stories/documents/export-completion-gate.patch AFTER the run.
// The test build holds the actual completion only when this script arms it.

// Then run:
// EXACT2=/path/to/exact EXACT_SIM=<simulator-udid> bun stories/documents/export-a-document.story.mjs
// Run interactively. Use the simulator or physical Exact touches for the native controls.
// Save into a NEW empty local Files directory; the last prompt takes its absolute host path.
import assert from 'node:assert/strict'
import {mkdir, readFile, readdir, rm, unlink, writeFile} from 'node:fs/promises'
import {isAbsolute, join, resolve} from 'node:path'
import {createInterface} from 'node:readline'
import {read15, fixtureUid} from '../../tools/test-server/read15.ts'

const app = resolve(import.meta.dirname, '../..')
assert.ok(process.env.EXACT_SIM, 'Set EXACT_SIM to the assigned simulator UDID')
const exact = resolve(app, process.env.EXACT2 ?? '../exact')
process.env.EXACT_APP_DIR = app
const {open, textOf} = await import(join(exact, 'scripts/agent.mjs'))
const server = Bun.serve({hostname: '127.0.0.1', port: 0, fetch: read15.handle})
const address = `http://127.0.0.1:${server.port}/hm/${fixtureUid}/export-sample?v=bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su#exporttext`
// An optional command file also allows a remote Exact driver to acknowledge each prompt.
const command = process.env.EXPORT_STORY_REPLY_FILE
const input = command ? undefined : createInterface({input: process.stdin, crlfDelay: Infinity})
const lines = input?.[Symbol.asyncIterator]()
let session
let gate
const noResult = async () => assert.equal(await text('page-details-export-result'), undefined)
const settle = async () => {
  await session.clock('settle')
  await session.clock('data')
  await session.clock('settle')
}
const prompt = async message => {
  console.log(message)
  if (command) {
    for (;;) {
      try {
        const reply = await readFile(command, 'utf8')
        await unlink(command)
        return reply.trim()
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
      await Bun.sleep(150)
    }
  }
  const line = await lines.next()
  assert.ok(!line.done, 'Walkthrough stopped before all assertions ran')
  return line.value.trim()
}
const waitFor = async (label, check) => {
  const deadline = performance.now() + 15_000
  do {
    const result = await check()
    if (result) return result
    await Bun.sleep(100)
  } while (performance.now() < deadline)
  assert.fail(`Timed out waiting for ${label}`)
}
const state = async key => {
  const {slots, derives} = await session.state()
  return slots[key] ?? derives[key]
}
const text = async id => {
  const {nodes} = await session.tree()
  const node = await session.find(id, false, false, nodes)
  return node ? textOf(nodes, node) : undefined
}
const details = async () => {
  await session.tap('trail-address')
  await waitFor('Field notes Page details', async () => {
    await settle()
    return await text('details-title') === 'Field notes'
  })
}
const start = () => session.tap('page-details-export')
const outcome = async expected => {
  await waitFor(expected, async () => {
    await settle()
    return await state('readExportStatus') === expected
  })
  await settle()
}
try {
  session = await open({host: 'ios', app, storage: 'document-export-story',
    env: {EXACT_AGENT_STORAGE_FRESH: '1'}, timing: 'platform', chrome: 'platform'})
  await settle()
  await session.tap('open-site')
  await settle()
  await session.type('site-url', address)
  await session.tap('site-url-open')
  await waitFor('versioned Field notes document', async () => {
    await settle()
    return await text('doc-title') === 'Field notes'
  })
  assert.equal(await state('currentAccount'), '')
  await details()
  assert.equal(await text('page-details-export'), 'Export')

  await start()
  await prompt('1. Dismiss the iOS share sheet without opening Files, then press Enter.')
  await outcome('canceled')
  assert.equal(await text('page-details-export-result'), undefined)
  console.log('PASS: share-sheet dismissal has no success line')

  await start()
  await prompt('2. Choose Save to Files. Go back to Browse, close Files, then dismiss the parent iOS share sheet and press Enter.')
  await outcome('canceled')
  await noResult()
  console.log('PASS: Files picker cancellation has no success line')

  const container = Bun.spawnSync(['xcrun', 'simctl', 'get_app_container', process.env.EXACT_SIM, 'media.hyper.seed', 'data'])
  assert.equal(container.exitCode, 0, container.stderr.toString())
  const gatePath = join(container.stdout.toString().trim(), 'tmp', 'seed-export-story-gate')
  await mkdir(gatePath) // Fail rather than reusing a gate from another test run.
  gate = gatePath
  const arm = join(gate, 'armed')
  await writeFile(arm, '', {flag: 'wx'})
  await start()
  await prompt('3. Choose Save to Files, save into a NEW empty local directory, then press Enter after the picker disappears.')
  await waitFor('real UIKit Save reply held at the native boundary', async () => await Bun.file(join(gate, 'held')).exists())
  assert.equal(await state('readExportStatus'), 'sharing')
  await noResult()
  await prompt('The successful native reply is held. Dismiss Seed Page details and press Enter.')
  await waitFor('closed Page details', async () => {
    await session.clock('settle')
    return await text('details-title') === undefined
  })
  assert.equal(await state('readExportStatus'), 'sharing')
  await unlink(arm)
  await outcome('shared')
  await details()
  assert.equal(await text('page-details-export-result'), 'Exported “Field notes”')
  console.log('PASS: real Save reply delivered while Page details was closed; success is shown on reopen')

  const destination = await prompt('Enter the absolute host path of the empty local destination you selected in Files:')
  assert.ok(isAbsolute(destination), 'The destination must be an absolute host path')
  const folder = join(destination, 'Field notes')
  assert.deepEqual((await readdir(folder)).sort(), ['Field checklist.txt', 'Field notes.md', 'Field photo.png'])
  const markdown = await readFile(join(folder, 'Field notes.md'), 'utf8')
  for (const expected of ['Field notes', 'A synthetic document for the export walkthrough.', 'Field notes body.', 'Field%20photo.png', 'Field%20checklist.txt']) {
    assert.ok(markdown.includes(expected), `Markdown is missing ${expected}`)
  }
  assert.equal(await readFile(join(folder, 'Field checklist.txt'), 'utf8'), 'Fixture attachment.\n')
  assert.equal((await readFile(join(folder, 'Field photo.png'))).subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  console.log('PASS: saved folder contains portable Markdown, image and attachment')
} finally {
  input?.close()
  try {
    if (gate) await rm(gate, {recursive: true, force: true})
  } finally {
    try { await session?.close() } finally { server.stop(true) }
  }
}
