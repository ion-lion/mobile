// US-SPACE-07: run with fixture-origin grants on a clean simulator. The in-memory
// fixture verifies the signed blob and never forwards it to a real Seed daemon.
import assert from 'node:assert/strict'
import {handlePeopleFixture} from '../../tools/test-server/people-fixture.ts'
import {profileAccount as owner} from '../../tools/test-server/profile-fixture.ts'

const member = 'z6MkneQquFpmkPtR3ZVtwqmX23HrBLscVT3861iB8CArivmh'
const fixture = 'http://localhost:4790'
const syntheticOwner = 'legal winner thank year wave sausage worth useful legal winner thank yellow'

async function control(action, payload) {
  const reply = await fetch(`${fixture}/people-fixture/${action}`, {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload),
  })
  assert.ok(reply.ok, `People fixture ${action}: ${await reply.text()}`)
}

export default {
  id: 'US-SPACE-07',
  title: 'Give someone write access',
  story: 'mobile/user-workflows/spaces/give-write-access',
  async run(t) {
    // The app must allow this test origin. Fail closed if the local port is not ours.
    const server = Bun.serve({hostname: '127.0.0.1', port: 4790, async fetch(req) {
      return await handlePeopleFixture(req, new URL(req.url)) ?? new Response(null, {status: 404})
    }})
    let writes = 0
    try {
      await control('start', {mode: ''})
      await t.step('Open Page details and tap People', async () => {
        // Setup: import the synthetic owner on a clean device and return to the reader.
        await t.tap('me-import')
        await t.type('me-import-text', syntheticOwner)
        await t.tap('me-import-save')
        await t.tap('me-done')
        await t.tap('open-site')
        await t.type('site-url', `${fixture}/hm/${owner}/writing`)
        await t.tap('site-url-open')
        await t.expectText('doc-title', 'Writing together')
        await t.tap('trail-address')
        await t.expectText('details-people-count', '2 people')
        await t.tap('details-people')
      })
      await t.step('Read who can write and who joined', async () => {
        await t.expectText(`people-role-${owner}`, 'Publisher')
        await t.expectText(`people-role-${member}`, 'Member')
      })
      await t.step('Invite Ana and check the recipient and scope', async () => {
        await t.tap('people-invite')
        await t.type('invite-search', 'Ana')
        await t.tap(`invite-${member}`)
        await t.expectText('grant-account', member)
        await t.expectText('grant-scope', '/writing')
        await t.expectText('grant-warning', 'Ana will be able to write this document and every document under it. This cannot be taken back.')
      })
      await t.step('Confirm once and see Ana become a Writer', async () => {
        writes = 1
        await t.tap('grant-confirm')
        await t.expectText(`people-role-${member}`, 'Writer')
      })
    } finally {
      try { await control('end', {writes}) } finally { server.stop(true) }
    }
  },
}
