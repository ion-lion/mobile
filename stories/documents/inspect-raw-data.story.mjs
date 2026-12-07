const genesis = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
const version = 'bafyreigdr56o6vhyt6wveb4bdnadzbfcs7hjymr4gsgbk6dpodkn7xk5ku.bafyreifzfjxxmf4t5crvuvkpufpm4argcbv6wmjheun6xqojfukhbrwltq'
const address = `hm://z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53/inspect-fixture?v=${version}`

export default {
  id: 'US-DOC-10',
  title: 'Inspect a resource’s raw data',
  story: 'mobile/user-workflows/documents/inspect-raw-data',
  url: '/me/server',
  async run(t) {
    await t.type('me-server-input', 'http://localhost:4790')
    await t.tap('me-server-connect')
    await t.see('me-server-list')
    await t.back()
    await t.step('Turn on Developer tools in Settings', async () => {
      await t.tap('developer-tools')
    })
    await t.step('Open Page details on a pinned document and choose Inspect', async () => {
      await t.tap('tab-read')
      await t.tap('open-site')
      await t.type('site-url', address)
      await t.tap('site-url-open')
      await t.tap('page-details')
      await t.tap('page-details-inspect')
      await t.see('inspect-revision')
      await t.see('inspect-json')
    })
    await t.step('Switch tabs, open a graph node, follow a CID and return', async () => {
      await t.tap('inspect-tab-Graph')
      await t.tap('inspect-node-0')
      await t.tap('inspect-version-object')
      await t.see('inspect-json')
      await t.tap(`inspect-cid-${genesis}`)
      await t.see('inspect-object-error')
      await t.tap('inspect-object-retry')
      await t.see('inspect-object-error')
      await t.tap('inspect-object-back')
      await t.tap('inspect-object-back')
      await t.tap('inspect-version-back')
      await t.tap('inspect-done')
      await t.see('doc-title')
    })
  },
}
