export default {
  id: 'US-SET-02',
  title: 'Clear my history and browsing data',
  story: 'mobile/user-workflows/settings/clear-history-and-browsing-data',
  async run(t) {
    await t.step('Open Privacy from the Identity button', async () => {
      await t.tap('open-site')
      await t.type('site-url', 'https://hyper.media/protocol/documents')
      await t.tap('site-url-open')
      await t.expectText('doc-title', 'Documents')
      await t.tap('trail-tabs')
      await t.tap('trail-new')
      await t.see('start-recent-visits')
      await t.tap('trail-identity')
      await t.tap('me-privacy')
      await t.expectText('privacy-title', 'Privacy')
    })
    await t.step('Cancel once, then confirm clearing recent visits', async () => {
      await t.tap('privacy-recent')
      await t.tap('privacy-recent-cancel')
      await t.gone('privacy-receipt')
      await t.tap('privacy-recent')
      await t.tap('privacy-recent-clear')
      await t.expectText('privacy-receipt', 'Recent visits cleared')
      await t.back()
      await t.tap('tab-read')
      await t.see('start-title')
      await t.gone('start-recent-visits')
    })
    await t.step('Confirm the separate website-data clear', async () => {
      await t.tap('open-site')
      await t.type('site-url', 'http://127.0.0.1:4790/privacy-fixture')
      await t.tap('site-url-browse')
      await t.see('web-frame')
      await t.tap('trail-identity')
      await t.tap('me-privacy')
      await t.tap('privacy-web')
      await t.tap('privacy-web-cancel')
      await t.tap('privacy-web')
      await t.tap('privacy-web-clear')
      await t.expectText('privacy-receipt', 'Browsing data cleared')
      await t.back()
      await t.tap('tab-read')
      await t.see('web-frame')
    })
  },
}
