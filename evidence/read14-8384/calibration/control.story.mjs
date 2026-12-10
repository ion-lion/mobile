// The pinned attributes page is public; start tools/test-server/index.ts on localhost:4790 for the field notes.
export default {
  id: 'read14-control',
  title: 'Read every Seed address without loss',
  story: 'mobile/user-workflows/reading/every-seed-address',
  async run(t) {
    const pin = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
    const site = 'z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53'
    await t.step('Tap the Open note control and check its destination', async () => {
      await t.tap('open-site')
      await t.type('site-url', `http://localhost:4790/hm/${site}/rich-reading?v=${pin}`)
      await t.tap('site-url-open')
      await t.see('cell-table-3')
      await t.expectText('cell-table-3', 'Row 1, Reading: 12 degrees')
      await t.tap('block-button-10')
      await t.see('unsupported-type-0')
      await t.expectText('unsupported-target-0', `hm://${site}/café?tag=%2f#part`)
      await t.expectText('code-block', 'Child remains readable')
    })
  },
}
