// Goes through the same source-page menu as the reader Contract test.
export default {
  id: 'US-SPACE-05',
  title: 'Publish my space to a web domain',
  story: 'mobile/user-workflows/spaces/publish-to-a-domain',
  async run(t) {
    await t.step('Open the space’s Web domain settings', async () => {
      await t.tap('open-site')
      await t.type('site-url', 'https://hyper.media/hm/z6Mko5npVz4Bx9Rf4vkRUf2swvb568SDbhLwStaha3HzgrLS')
      await t.tap('site-url-open')
      await t.tap('page-details')
      await t.tap('space-settings')
      await t.tap('space-web-domain')
      await t.see('web-domain-read-only')
    })
    await t.pending('Publish and manage a disposable hosted space using an authorized hosting account')
    await t.pending('Choose Publish to a domain from the new-space invitation')
  },
}
