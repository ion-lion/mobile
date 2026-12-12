// US-SPACE-04 — https://hyper.media/hm/z6MktvG6kqNn52qjFnQNpZp731QrrY5hhKHLNu238b7QzaPK/mobile/user-workflows/spaces/set-space-navigation
// Build the current mobile checkout for the assigned simulator first, then run:
// EXACT2=/path/to/exact EXACT_SIM=<simulator-udid> bun stories/spaces/set-space-navigation.story.mjs
// Uses disposable app storage and a loopback-only fixture; no live space or real credentials.
import assert from 'node:assert/strict'
import {join, resolve} from 'node:path'
import {body, createSpaceSettingsFixture, guideName, homeName, phrase} from '../../tools/test-server/space-settings-fixture.mjs'

export async function startFixture() {
  const fixture = await createSpaceSettingsFixture()
  const server = Bun.serve({hostname: '127.0.0.1', port: 0, fetch: fixture.handle})
  return Object.assign(fixture, {server, address: `${server.url.origin}/hm/${fixture.uid}`})
}

const story = {
  id: 'US-SPACE-04',
  title: 'Set my space’s navigation and display',
  story: 'mobile/user-workflows/spaces/set-space-navigation',
  async run() {
    assert.ok(process.env.EXACT_SIM, 'Set EXACT_SIM to the assigned simulator UDID')
    const app = resolve(import.meta.dirname, '../..')
    const exact = resolve(app, process.env.EXACT2 ?? '../exact')
    process.env.EXACT_APP_DIR = app
    const {open, textOf} = await import(join(exact, 'scripts/agent.mjs'))
    const fixture = await startFixture()
    const external = 'https://example.com/contact'
    let session
    try {
      session = await open({host: 'ios', app, storage: 'space-navigation-story',
        env: {EXACT_AGENT_STORAGE_FRESH: '1'}, timing: 'platform', chrome: 'platform'})
      const settle = async () => {
        await session.clock('settle')
        await session.clock('data')
        await session.clock('settle')
      }
      const wait = async (label, check) => {
        const deadline = performance.now() + 15000
        do {
          await settle()
          if (await check()) return
          await Bun.sleep(100)
        } while (performance.now() < deadline)
        assert.fail(`Timed out waiting for ${label}`)
      }
      const read = async id => {
        const {nodes} = await session.tree()
        const node = await session.find(id, false, false, nodes)
        return node && !node.inactive ? {value: textOf(nodes, node, true)} : undefined
      }
      const text = (id, value) => wait(`${id} = ${value}`, async () => String((await read(id))?.value) === value)
      const see = id => wait(id, () => read(id))
      const absent = id => wait(`${id} to disappear`, async () => !(await read(id)))
      const tap = async id => { await see(id); await session.tap(id) }
      const type = async (id, value) => { await see(id); await session.type(id, value) }
      const openSettings = async section => {
        await tap('open-space-settings')
        await tap(`space-settings-${section}`)
        await text('space-settings-title', section === 'general' ? 'General' : 'Navigation')
      }
      const addExternal = async (name, url, start = true) => {
        if (start) {
          await tap('space-link-new')
          await tap('space-link-external')
        }
        await type('space-link-url', url)
        await type('space-link-name', name)
        await tap('space-link-add')
      }
      const confirmNavigation = async () => {
        await text('space-link-title-0', 'Contact')
        await text('space-link-target-0', external)
        await text('space-link-title-1', 'Guide')
        await text('space-link-target-1', fixture.guideRef)
        await absent('space-link-title-2')
        await text('space-layout', 'Center')
        await text('space-width', 'L')
        await text('space-outline', 'false')
      }

      await tap('trail-identity')
      await tap('me-import')
      await type('me-import-text', phrase)
      await text('me-import-status', '12 words, checksum OK.')
      await type('me-import-name', 'Fixture-Owner')
      await tap('me-import-save')
      await text('me-current-name', 'Fixture-Owner')
      await tap('me-done')
      await tap('open-site')
      await type('site-url', fixture.address)
      await tap('site-url-open')
      await text('doc-title', homeName)
      await tap('trail-address')
      await openSettings('navigation')
      await text('space-links-empty', 'No links added yet')

      await tap('space-link-new')
      await tap('space-link-document')
      await type('space-link-search', 'field guide')
      await tap('space-doc-0')
      await text('space-link-selected', `Selected: ${fixture.guideRef}`)
      await type('space-link-name', 'Guide')
      await tap('space-link-add')
      await text('space-settings-message', 'Link added to the top bar')
      await addExternal('Contact', 'not a URL')
      await text('space-link-url-error', 'Enter a valid web address')
      assert.equal(fixture.writes, 0)
      await addExternal('Contact', external, false)
      await text('space-link-title-1', 'Contact')
      await addExternal('Temporary', 'https://example.com/temporary')
      await text('space-link-title-2', 'Temporary')

      // Deterministic accessible alternatives to a native drag and swipe.
      await tap('space-links-manage')
      await tap('space-link-up-1')
      await text('space-settings-message', 'Contact moved to position 1')
      await tap('space-link-remove-2')
      await text('space-settings-message', 'Link removed from the top bar')
      await tap('space-settings-back')
      await type('space-layout', 'Center')
      await type('space-width', 'L')
      await tap('space-outline')
      await confirmNavigation()

      await tap('space-settings-save')
      await text('space-settings-error', 'The server refused the settings (503). Try again.')
      await confirmNavigation()
      assert.equal(fixture.writes, 1)
      assert.equal(fixture.accepted, 0)
      assert.equal(fixture.home.version, fixture.initialVersion)
      await tap('space-settings-retry')
      await text('space-settings-success', 'Navigation updated')
      assert.equal(fixture.accepted, 1)
      assert.notEqual(fixture.home.version, fixture.initialVersion)
      assert.deepEqual(fixture.home.metadata.theme, {headerLayout: 'Center'})
      assert.equal(fixture.home.metadata.contentWidth, 'L')
      assert.equal(fixture.home.metadata.showOutline, false)
      assert.deepEqual(fixture.home.detachedBlocks.navigation.children.map(({block}) => [block.text, block.link]),
        [['Contact', external], ['Guide', fixture.guideRef]])
      await openSettings('navigation')
      await confirmNavigation()
      await tap('space-settings-back')
      await tap('space-settings-general')

      // Draft leaves all wire and reader state alone until saved.
      await tap('space-document-browser')
      await tap('space-settings-back')
      await text('space-settings-keep', 'Keep editing')
      await tap('space-settings-keep')
      await text('space-document-browser', 'false')
      await tap('space-settings-back')
      await tap('space-settings-discard')
      await tap('space-settings-general')
      await text('space-document-browser', 'true')
      assert.equal(fixture.writes, 2)
      for (const id of ['space-activity-tabs', 'space-conversations', 'space-document-browser', 'space-collection-controls']) {
        await tap(id)
        await text(id, 'false')
      }
      await tap('space-settings-save')
      await text('space-settings-success', 'Space settings saved')
      assert.equal(fixture.writes, 3)
      assert.equal(fixture.accepted, 2)
      for (const key of ['showConversations', 'showActivity', 'showDocumentBrowser', 'showCollectionControls']) {
        assert.equal(fixture.home.metadata[key], false, key)
      }
      assert.equal(fixture.home.metadata.name, homeName)
      assert.equal(fixture.home.metadata.summary, 'Keep this Home summary.')
      assert.deepEqual(fixture.home.content, body)
      await absent('details-directory')
      await absent('space-activity')
      await session.back()
      await absent('details-title')
      await text('doc-title', homeName)
      await absent('open-directory')
      await absent('open-discussion')
      await tap('open-site-menu')
      await text('site-menu-link-0', 'Contact')
      await text('site-menu-link-1', 'Guide')
      await absent('site-menu-link-2')
      await tap('site-menu-link-1')
      await text('doc-title', guideName)
      await tap('open-site-menu')
      await text('site-menu-link-0', 'Contact')
      await text('site-menu-link-1', 'Guide')
      console.log('PASS: edited, retried, discarded and published space settings; reader menu follows saved order')
    } finally {
      try { await session?.close() } finally { fixture.server.stop(true) }
    }
  },
}

export default story

if (import.meta.main) await story.run()
