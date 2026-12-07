// US-APPS-12 — synthetic loopback fixture; never publishes to a hosted space.
// Start the mobile test server, reset /create-tool-fixture/reset, and import the
// public fixture identity before running. See create-tool.test.contract for setup and failure cases.
const owner = 'hm://z6MkqqiSjqcT9NasDUXiymyB8kpgz6h3CNQaghGAoXsaYJ2f'
const fixture = `http://localhost:4790/hm/${owner.slice(5)}`

async function open(t, suffix = '') {
  await t.tap('open-site')
  await t.type('site-url', fixture + suffix)
  await t.tap('site-url-open')
  await t.see('doc-title')
}

async function create(t, name) {
  await t.see('new-tool-hint')
  await t.type('new-tool-name', name)
  await t.type('new-tool-description', 'A signed fixture tool that does not run.')
  await t.tap('new-tool-submit')
  await t.gone('new-tool-submit')
  await t.see('doc-title')
}

export default {
  id: 'US-APPS-12',
  title: 'Create a tool',
  story: 'mobile/user-workflows/apps/create-a-tool',
  url: '/',
  async run(t) {
    for (const [host, name] of [['app', 'App fixture tool'], ['agent', 'Agent fixture tool']]) {
      await t.step(`Create a tool in the signed ${host}`, async () => {
        await open(t, `/tool-${host}`)
        await t.tap('doc-tools')
        await t.tap('new-tool-launch')
        await create(t, name)
        await t.tap('trail-back')
        await t.tap('doc-tools')
        await t.see(`listed-tool-${name}`)
      })
    }
    await t.step('Create a standalone tool from the writable space', async () => {
      await open(t)
      await t.tap('doc-new')
      await t.tap('doc-new-tool')
      await create(t, 'Standalone fixture tool')
      await t.see('standalone-tool-notice')
    })
  },
}
