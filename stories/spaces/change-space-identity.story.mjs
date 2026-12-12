// US-SPACE-03 — interactive native walkthrough; local fixtures only.
// On the assigned simulator with the exact head installed:
// EXACT2=/path/to/exact EXACT_SIM=<udid> ./dev stories/spaces/change-space-identity.story.mjs
// Prepare a wide picture in Photos, a tall picture in Files, and a non-image in Files.
// Record the assigned simulator separately; optional IDENTITY_EVIDENCE captures checkpoints.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdir} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {createInterface} from 'node:readline/promises'
import {CID} from 'multiformats/cid'
import {create} from 'multiformats/hashes/digest'
import {handleProfileFixture, identityFixtureBlock, profileAccount, profileFixtureMnemonic, seedSpaceIdentityFixture} from '../../tools/test-server/profile-fixture.ts'
import {readFixture} from '../../tools/test-server/read-fixture.ts'

assert.ok(process.env.EXACT_SIM, 'Set EXACT_SIM to the assigned simulator')
const app = resolve(import.meta.dirname, '../..')
const exact = resolve(app, process.env.EXACT2 ?? '../exact')
process.env.EXACT_APP_DIR = app
const {open, textOf} = await import(join(exact, 'scripts/agent.mjs'))
const evidence = process.env.IDENTITY_EVIDENCE && resolve(process.env.IDENTITY_EVIDENCE)
if (evidence) await mkdir(evidence, {recursive: true})
const oldName = 'Identity fixture before'
const newName = 'Cedar Field Studio'
const owner = `hm://${profileAccount}`
const otherUid = 'z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53'
const oldVersion = await seedSpaceIdentityFixture()
const artwork = new Map()
let refuseSave = false
const server = Bun.serve({hostname: '127.0.0.1', port: 0, async fetch(req) {
  const url = new URL(req.url)
  if (url.pathname.startsWith('/ipfs/')) {
    const cid = url.pathname.slice(6)
    if (req.method === 'GET') {
      const image = artwork.get(cid)
      return image ? new Response(image.bytes, {headers: {'Content-Type': image.type}}) : new Response(null, {status: 404})
    }
    if (req.method === 'POST') {
      const bytes = new Uint8Array(await req.arrayBuffer())
      const expected = CID.createV1(0x55, create(0x12, createHash('sha256').update(bytes).digest())).toString()
      const png = Buffer.from(bytes.subarray(0, 8)).toString('hex') === '89504e470d0a1a0a'
      const jpg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
      if (cid !== expected || bytes.length > 1_048_576 || (!png && !jpg)) return new Response(null, {status: 409})
      artwork.set(cid, {bytes, type: png ? 'image/png' : 'image/jpeg'})
      return new Response(null, {status: 204})
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/PublishBlobs' && refuseSave) {
    refuseSave = false
    return Response.json({error: 'Intentional local retry check'}, {status: 503})
  }
  const profile = await handleProfileFixture(req, url)
  if (profile) return profile
  if (req.method === 'GET') return readFixture(url)
  return new Response(null, {status: 404})
}})
const origin = `http://127.0.0.1:${server.port}`
const live = `${origin}/hm/${profileAccount}`
const pinned = `${live}?v=${oldVersion}`
const other = `${origin}/hm/${otherUid}`
const readHome = async (id = owner) => {
  const res = await fetch(`${origin}/api/Resource?${new URLSearchParams({id})}`)
  return (await res.json()).json.document
}
const before = await readHome()
const input = createInterface({input: process.stdin, output: process.stdout})
let session
try {
  session = await open({host: 'ios', app, storage: 'space-identity-story',
    env: {EXACT_AGENT_STORAGE_FRESH: '1'}, timing: 'platform', chrome: 'platform'})
  const state = async key => {
    const {slots, derives} = await session.state()
    return slots[key] ?? derives[key]
  }
  const find = async id => {
    const {nodes} = await session.tree()
    const node = await session.find(id, false, false, nodes)
    return node && {text: textOf(nodes, node)}
  }
  const until = async (label, check) => {
    const deadline = performance.now() + 20_000
    do {
      await session.clock('data')
      await session.clock('settle')
      const result = await check()
      if (result) return result
    } while (performance.now() < deadline)
    assert.fail(`Timed out waiting for ${label}`)
  }
  const see = (id, expected) => until(expected ?? id, async () => {
    const node = await find(id)
    return node && (expected === undefined || node.text === expected)
  })
  const tap = async id => { await see(id); await session.tap(id) }
  const shot = async name => { if (evidence) await session.screenshot(join(evidence, `${name}.png`), true) }
  const address = async (url, title) => {
    await tap('open-site')
    await see('site-url')
    await session.type('site-url', url)
    await tap('site-url-open')
    await see('doc-title', title)
  }
  const pick = async (field, source, instructions) => {
    await tap(`space-identity-${field}-change`)
    await tap(`space-identity-${field}-${source}`)
    await input.question(`${instructions} Press Enter once the picker is closed. `)
  }

  console.log('Import the public fixture key and open the existing home')
  await tap('start-identity')
  await tap('me-server')
  await see('me-server-input')
  await session.type('me-server-input', origin)
  await tap('me-server-connect')
  await until('configured local gateway', async () => await state('server') === origin)
  await session.back()
  await tap('me-import')
  await see('me-import-text')
  await session.type('me-import-text', profileFixtureMnemonic)
  await tap('me-import-save')
  await until('the fixture identity', async () => await state('currentAccount') === profileAccount)
  await tap('me-done')
  await address(live, oldName)
  await see('doc-site', oldName)
  await shot('01-home-before')
  await tap('bookmark-star')
  await until('saved live home', async () => (await state('readSavedUrls')).length === 1)
  await tap('trail-address')
  await tap('page-details-space-settings')
  await tap('space-settings-identity')
  await see('space-identity-name', oldName)
  await session.type('space-identity-name', newName)
  await see('space-identity-preview-name', newName)
  await tap('space-identity-back')
  await tap('space-identity-keep')
  await see('space-identity-name', newName)

  console.log('Stage media through the real iOS pickers, crop controls and error recovery')
  await pick('logo', 'photos', 'Choose the wide image in Photos.')
  await see('space-identity-logo-crop-preview')
  await shot('02-square-logo-crop')
  await tap('space-identity-logo-use')
  await see('space-identity-logo-picture')
  await pick('cover', 'files', 'Choose the non-image in Files.')
  await see('space-identity-cover-error', 'Failed to process image')
  await shot('03-image-recovery')
  await tap('space-identity-cover-dismiss-error')
  await pick('cover', 'files', 'Choose the tall image in Files.')
  await see('space-identity-cover-crop-preview')
  await shot('04-wide-cover-crop')
  await tap('space-identity-cover-use')
  await see('space-identity-cover-picture')
  await pick('favicon', 'photos', 'Choose a second image for the favicon.')
  await see('space-identity-favicon-picture')
  assert.equal(artwork.size, 0, 'Staging must not upload')
  refuseSave = true
  await tap('space-identity-save')
  await see('space-identity-save-error')
  await see('space-identity-name', newName)
  assert.equal((await readHome()).version, before.version)
  await shot('05-retry')
  await tap('space-identity-save-retry')
  await see('space-identity-updated', 'Space identity updated')
  const after = await readHome()
  assert.notEqual(after.version, before.version)
  assert.equal(after.metadata.name, newName)
  assert.equal(after.metadata.summary, before.metadata.summary)
  assert.deepEqual(after.content, [{block: identityFixtureBlock}])
  assert.deepEqual(after.content, before.content)
  for (const [field, type] of [['seedExperimentalLogo', 'image/png'], ['cover', 'image/jpeg'], ['icon', 'image/png']]) {
    assert.match(after.metadata[field], /^ipfs:\/\//)
    assert.equal(artwork.get(after.metadata[field].slice(7))?.type, type)
  }
  console.log('PASS: owner signatures, original body/summary, and content-addressed artwork')
  await shot('06-updated')
  await tap('space-settings-back')
  await session.back()
  await see('doc-title', newName)
  await see('doc-site', newName)
  await until('updated home artwork and site icon', async () => {
    const [page] = await state('readShownPages')
    return page?.logo.includes(after.metadata.seedExperimentalLogo.slice(7)) &&
      page.cover.includes(after.metadata.cover.slice(7)) && page.siteIcon.includes(after.metadata.icon.slice(7))
  })
  await shot('07-home-after')
  await tap('trail-tabs')
  const liveTab = (await state('trail')).selected
  await until('updated tab label', async () => (await find(`trail-select-${liveTab}`))?.text.includes(newName))
  await shot('08-live-tab')
  await tap('trail-new')
  await see('bookmark-tile-0-title', newName)
  await shot('09-bookmark')

  // Open these variants using the same address bar as a person; verify the old revision through the fixture too.
  await address(pinned, oldName)
  await tap('trail-address')
  assert.ok(!(await find('page-details-space-settings')), 'An owned pinned revision is ineligible')
  assert.deepEqual(await readHome(`${owner}?v=${oldVersion}`), before)
  await shot('10-owned-pinned')
  await session.back()
  await tap('trail-back')
  await address(other, 'Hypermedia')
  await tap('trail-address')
  assert.ok(!(await find('page-details-space-settings')), 'An unrelated space is ineligible')
  await shot('11-other-space')
  console.log('PASS: pinned revision and unrelated space did not inherit owner controls')
} finally {
  input.close()
  try { await session?.close() } finally { server.stop(true) }
}
