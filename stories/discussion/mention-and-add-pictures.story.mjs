// US-DISC-07. This read-only fixture does not persist comments or serve mention candidates.
const document = 'hm://z6MkfzKMhF9k1oPaQsShWAg8xJzbWf5kaZgn1MkeZvhcAsmB/bookmark-discussion'

export default {
  id: 'US-DISC-07',
  title: 'Mention people and documents, and add pictures, in a comment',
  story: 'mobile/user-workflows/discussion/mention-and-add-pictures',
  url: '/me/server',
  async run(t) {
    await t.step('Type @ in the comment sheet, or paste a Seed link', async () => {
      await t.type('me-server-input', 'http://localhost:4790')
      await t.tap('me-server-connect')
      await t.tap('tab-me')
      await t.tap('me-import')
      await t.type('me-import-text', 'legal winner thank year wave sausage worth useful legal winner thank yellow')
      await t.tap('me-import-save')
      await t.tap('tab-read')
      await t.tap('open-site')
      await t.type('site-url', document)
      await t.tap('site-url-open')
      await t.tap('discussion-add')
      await t.type('compose-text', '@fixture')
      await t.see('mention-retry')
      await t.tap('mention-close')
      await t.gone('mention-results')
      await t.session.type('compose-text', {clipboard: 'paste', text: document})
      await t.session.clock('until state discussChips.0.label == "Bookmark discussion fixture" within 8000')
    })
    await t.step('Choose and remove a photo in the comment and reply composers', async () => {
      async function photo() {
        await t.tap('comment-add-photo')
        await t.session.type('@comment-photo-picker', 'assets/icon-1024.png\n')
        await t.see('comment-photo')
        await t.tap('comment-remove-photo')
        await t.gone('comment-photo')
      }
      await photo()
      await t.tap('compose-cancel')
      await t.tap('thread-0')
      await t.see('reply-composer')
      await photo()
    })
    await t.pending('Post and check the thread and recipient Inbox', 'requires two identities on a writable test daemon; check separately')
  },
}
