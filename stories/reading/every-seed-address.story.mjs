// The pinned attributes page is public; start tools/test-server/index.ts on localhost:4790 for the field notes.
export default {
  id: 'US-READ-14',
  title: 'Read every Seed address without loss',
  story: 'mobile/user-workflows/reading/every-seed-address',
  async run(t) {
    const pin = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
    for (const name of ['attributes', 'metadata']) {
      await t.step(`Read the pinned ${name} address`, async () => {
        const address = `https://hyper.media/hm/z6MkuBbsB1HbSNXLvJCRCrPhimY6g7tzhr4qvcYKPuSZzhno/i/mobile-every-seed-address/:${name}?tag=%2f&v=${pin}&tag=a+b`
        await t.tap('open-site')
        await t.type('site-url', address)
        await t.tap('site-url-open')
        await t.see('attribute-key-0')
        await t.expectText('attributes-version', `Pinned version: ${pin}`)
        await t.expectText('attributes-address', address)
        await t.expectText('attributes-site', 'Read from https://hyper.media')
      })
    }
    const site = 'z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53'
    await t.step('Read the changes through the selected revision', async () => {
      const address = `http://localhost:4790/hm/z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53/revision-fixture/:activity/versions?%76=bafyreigdr56o6vhyt6wveb4bdnadzbfcs7hjymr4gsgbk6dpodkn7xk5ku`
      await t.tap('open-site')
      await t.type('site-url', address)
      await t.tap('site-url-open')
      await t.see('revision-id-0')
      await t.expectText('history-address', address)
      await t.expectText('revision-message-0', 'Archived observation')
      await t.expectText('revision-message-1', 'First observation')
    })
    await t.step('Read a labelled table cell and follow the annotated link', async () => {
      await t.tap('open-site')
      await t.type('site-url', `http://localhost:4790/hm/${site}/rich-reading?v=${pin}`)
      await t.tap('site-url-open')
      await t.see('cell-table-3')
      await t.expectText('cell-table-3', 'Row 1, Reading: 12 degrees')
      await t.tap('prose-marks-link-3')
      await t.see('unsupported-type-0')
      await t.expectText('unsupported-target-0', `hm://${site}/café?tag=%2f#part`)
      await t.expectText('code-block', 'Child remains readable')
    })
    await t.step('Open the discussion and read the original root and reply text', async () => {
      await t.tap('thread-0')
      await t.see('thread-root')
      await t.expectText('thread-root', 'Instrument reading')
      await t.expectText('thread-reply-1', 'Historical note')
      await t.expectText('thread-reply-2', 'Field report')
    })
    await t.pending('Verify all remaining entry points and rich content with VoiceOver at maximum text size')
  },
}
