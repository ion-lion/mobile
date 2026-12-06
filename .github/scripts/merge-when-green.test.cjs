// Run with: node --test .github/scripts/merge-when-green.test.cjs
const test = require('node:test')
const assert = require('node:assert/strict')
const {decide, pathRisk, ionReview} = require('./merge-when-green.cjs')

const HEAD = 'a'.repeat(40)
const OLD = 'b'.repeat(40)
const pr = (over = {}) => ({
  state: 'open',
  draft: false,
  mergeable: true,
  head: {sha: HEAD},
  user: {login: 'ion-lion', type: 'User'},
  ...over,
})
const review = (id, login, state, commit = HEAD, type = 'User') => ({id, user: {login, type}, state, commit_id: commit})
const check = (id, name, conclusion, status = 'completed') => ({id, name, status, conclusion})
const ion = (id, verdict, head = HEAD, risk = 'low', login = 'ion-lion') => ({
  id,
  user: {login, type: 'User'},
  html_url: `https://example.test/c/${id}`,
  body: `<!-- ion-review -->\n**Ion review: ${verdict}**\nHead: ${head}\nRisk: ${risk}\n\nRan bun run test: 418 pass.`,
})
const file = (filename, additions = 10, deletions = 2) => ({filename, additions, deletions})
const base = (over = {}) => ({
  pr: pr(),
  reviews: [],
  permissionByLogin: {maintainer: 'admin', outsider: 'read', 'ion-lion': 'triage'},
  checkRuns: [check(1, 'test', 'success')],
  workflowRuns: [],
  files: [file('read.contract')],
  comments: [ion(1, 'approve')],
  authorTrusted: true,
  ...over,
})

test("Ion's approval of the current head queues a trusted author's low-risk change", () => {
  assert.deepEqual(decide(base()), {ok: true, approvers: ['ion-lion'], via: 'ion'})
})

test("Ion's approval of an older head does not count", () => {
  const result = decide(base({comments: [ion(1, 'approve', OLD)]}))
  assert.equal(result.ok, false)
  assert.match(result.reasons.join(), /not reviewed the current head aaaaaaa yet \(its last review was of bbbbbbb\)/)
})

test("the newest of Ion's reviews decides, and only Ion's account counts", () => {
  assert.equal(decide(base({comments: [ion(1, 'approve'), ion(2, 'changes')]})).ok, false)
  assert.equal(decide(base({comments: [ion(1, 'changes'), ion(2, 'approve')]})).ok, true)
  const forged = decide(base({comments: [ion(1, 'approve', HEAD, 'low', 'mallory')]}))
  assert.match(forged.reasons.join(), /Ion has not reviewed/)
})

test('high-risk paths wait for a maintainer even with Ion approving', () => {
  for (const path of ['.github/workflows/test.yml', 'tools/clipper-deploy.py', 'src/crypto/keys.ts', 'bun.lock', 'REVIEW.md']) {
    const result = decide(base({files: [file('read.contract'), file(path)]}))
    assert.equal(result.ok, false, path)
    assert.equal(result.needsMaintainer, true, path)
    assert.match(result.reasons.join(), /high risk/, path)
  }
})

test('a rename out of a high-risk path is high risk too', () => {
  assert.equal(pathRisk([{filename: 'src/old.ts', previous_filename: 'src/crypto/keys.ts', additions: 0, deletions: 0}]).length, 1)
})

test('identity, vault and agent instructions merge on Ion\'s approval alone', () => {
  for (const path of ['me.contract', 'vault.contract', 'src/vault/api.ts', 'src/identity/keys.ts', 'AGENTS.md', 'app.json', 'exact.rev']) {
    assert.equal(decide(base({files: [file(path)]})).ok, true, path)
  }
})

test('a very large change, or Ion rating it high, waits for a maintainer', () => {
  assert.match(decide(base({files: [file('read.contract', 19000, 2000)]})).reasons.join(), /21000 lines/)
  assert.match(decide(base({comments: [ion(1, 'approve', HEAD, 'high')]})).reasons.join(), /Ion rated it high risk/)
})

test("a maintainer's approval of the head merges anything, high risk included", () => {
  const result = decide(base({reviews: [review(1, 'maintainer', 'APPROVED')], files: [file('src/vault/api.ts')], comments: []}))
  assert.deepEqual(result, {ok: true, approvers: ['maintainer'], via: 'maintainer'})
})

test("an untrusted author needs a maintainer, whatever Ion says", () => {
  const result = decide(base({pr: pr({user: {login: 'outsider'}}), authorTrusted: false}))
  assert.equal(result.needsMaintainer, true)
  assert.match(result.reasons.join(), /not a trusted author/)
})

test("agents' GitHub approvals never count as a maintainer's", () => {
  const result = decide(
    base({reviews: [review(1, 'ericvicenti-agent[bot]', 'APPROVED', HEAD, 'Bot')], comments: [], permissionByLogin: {'ericvicenti-agent[bot]': 'write'}}),
  )
  assert.equal(result.ok, false)
})

test('a maintainer requesting changes blocks, even with Ion approving', () => {
  const result = decide(base({reviews: [review(1, 'maintainer', 'CHANGES_REQUESTED')]}))
  assert.match(result.reasons.join(), /@maintainer requested changes/)
})

test('waits for running checks, refuses failed ones, drafts and conflicts', () => {
  assert.match(decide(base({checkRuns: [check(1, 'test', null, 'in_progress')]})).reasons.join(), /still running: test/)
  assert.match(decide(base({checkRuns: [check(1, 'test', 'failure')]})).reasons.join(), /failed: test/)
  assert.match(decide(base({pr: pr({draft: true})})).reasons.join(), /draft/)
  assert.match(decide(base({pr: pr({mergeable: false})})).reasons.join(), /conflicts/)
})

test('a re-run replaces the failed attempt it retried', () => {
  assert.equal(decide(base({checkRuns: [check(1, 'test', 'failure'), check(2, 'test', 'success')]})).ok, true)
})

test("an unreadable review counts as no approval and as high risk", () => {
  const parsed = ionReview([{id: 1, user: {login: 'ion-lion'}, body: '<!-- ion-review -->\nlooks fine', html_url: ''}])
  assert.equal(parsed.verdict, 'unreadable')
  assert.equal(parsed.risk, 'high')
})
