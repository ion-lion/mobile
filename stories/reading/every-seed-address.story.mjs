// Read a real historical page on the production gateway. Loopback variants live in read-fidelity.test.contract.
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
    await t.pending('Verify all remaining entry points and rich content with VoiceOver at maximum text size')
  },
}
