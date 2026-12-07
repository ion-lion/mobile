import {expect, test} from 'bun:test'
import {
  COMMENT_DRAFT_FILE, discardCommentDraft, getCommentDraft, listCommentDrafts, saveCommentDraft,
  type CommentDraftFs,
} from '../local-drafts'

const owner = 'z111111111111'
const other = 'z222222222222'
const target = `${owner}/first`
const second = `${owner}/second`
const draft = (at = target, text = 'offline', updatedAtMs = 100) =>
  ({target: at, title: 'Document', server: 'https://hyper.media', text, updatedAtMs})

function fixture() {
  let bytes: Uint8Array | undefined
  let readError: Error | undefined
  let writeError: Error | undefined
  let writeGate: Promise<void> | undefined
  let releaseWrite: (() => void) | undefined
  const fs: CommentDraftFs = {
    async readFile(path) {
      expect(path).toBe(COMMENT_DRAFT_FILE)
      if (readError) throw readError
      if (!bytes) throw Object.assign(new Error('missing'), {code: 'ENOENT'})
      return bytes
    },
    async atomicWriteFile(path, next) {
      expect(path).toBe(COMMENT_DRAFT_FILE)
      if (writeError) throw writeError
      if (writeGate) await writeGate
      bytes = next
    },
  }
  return {
    fs,
    raw: () => bytes && JSON.parse(new TextDecoder().decode(bytes)),
    setRaw: (rows: unknown) => { bytes = new TextEncoder().encode(JSON.stringify(rows)) },
    failRead: (error?: Error) => { readError = error },
    failWrite: (error?: Error) => { writeError = error },
    pauseWrite: () => { writeGate = new Promise<void>((resolve) => { releaseWrite = resolve }) },
    resumeWrite: () => { releaseWrite?.(); writeGate = undefined },
  }
}

test('same target belongs to independent stable identities; two pages sort and reload', async () => {
  const f = fixture()
  const a = await saveCommentDraft(f.fs, owner, draft(target, 'first', 100))
  const b = await saveCommentDraft(f.fs, owner, draft(second, 'second', 200))
  await saveCommentDraft(f.fs, other, draft(target, 'other', 300))
  expect((await listCommentDrafts(f.fs, owner)).items).toEqual([b, a])
  expect(await getCommentDraft(f.fs, other, target)).toMatchObject({text: 'other'})
  expect((await listCommentDrafts(f.fs, owner)).incomplete).toBe(false)
  expect(f.raw()).toHaveLength(3)
  expect(await getCommentDraft(f.fs, owner, `${owner}/missing`)).toBeNull()
})

test('individual bad rows are excluded but retained across saves and discard', async () => {
  const f = fixture()
  const saved = await saveCommentDraft(f.fs, owner, draft())
  f.setRaw([{owner, target: second, text: 42}, f.raw()[0], null])
  expect(await listCommentDrafts(f.fs, owner)).toEqual({owner, items: [saved], incomplete: true})
  await saveCommentDraft(f.fs, owner, draft(second, 'new'))
  expect(f.raw()[0]).toEqual({owner, target: second, text: 42})
  expect(await discardCommentDraft(f.fs, owner, target, saved.revision)).toBe('removed')
  expect(f.raw()).toContain(null)
  expect((await listCommentDrafts(f.fs, owner)).items.map((row) => row.target)).toEqual([second])
})

test('read failure is incomplete, and mutation refuses to overwrite a failed or unreadable file', async () => {
  const f = fixture()
  await saveCommentDraft(f.fs, owner, draft())
  const before = f.raw()
  f.failRead(new Error('offline filesystem'))
  expect(await listCommentDrafts(f.fs, owner)).toEqual({owner, items: [], incomplete: true})
  await expect(getCommentDraft(f.fs, owner, target)).rejects.toThrow('offline filesystem')
  await expect(saveCommentDraft(f.fs, owner, draft(second))).rejects.toThrow('offline filesystem')
  await expect(discardCommentDraft(f.fs, owner, target, 'old')).rejects.toThrow('offline filesystem')
  f.failRead()
  expect(f.raw()).toEqual(before)
  f.setRaw({unexpected: true})
  expect((await listCommentDrafts(f.fs, owner)).incomplete).toBe(true)
  await expect(saveCommentDraft(f.fs, owner, draft())).rejects.toThrow('Invalid comment drafts file')
})

test('failed atomic write retains old revision; subsequent write and discard still run', async () => {
  const f = fixture()
  const first = await saveCommentDraft(f.fs, owner, draft())
  f.failWrite(new Error('disk full'))
  await expect(saveCommentDraft(f.fs, owner, draft(target, 'edit'))).rejects.toThrow('disk full')
  expect(await getCommentDraft(f.fs, owner, target)).toEqual(first)
  f.failWrite()
  const edited = await saveCommentDraft(f.fs, owner, draft(target, 'edit'))
  expect(edited.revision).not.toBe(first.revision)
  expect(await discardCommentDraft(f.fs, owner, target, first.revision)).toBe('changed')
  expect(await getCommentDraft(f.fs, owner, target)).toEqual(edited)
  expect(await discardCommentDraft(f.fs, owner, target, edited.revision)).toBe('removed')
  expect(await discardCommentDraft(f.fs, owner, target, edited.revision)).toBe('removed')
  expect(await getCommentDraft(f.fs, owner, target)).toBeNull()
})

test('queued writes and compare-revision discard are ordered across owners', async () => {
  const f = fixture()
  const first = await saveCommentDraft(f.fs, owner, draft())
  f.pauseWrite()
  const secondSave = saveCommentDraft(f.fs, owner, draft(target, 'late'))
  const otherSave = saveCommentDraft(f.fs, other, draft(target, 'other'))
  const staleDiscard = discardCommentDraft(f.fs, owner, target, first.revision)
  f.resumeWrite()
  const secondSaved = await secondSave
  await otherSave
  expect(await staleDiscard).toBe('changed')
  expect(await discardCommentDraft(f.fs, owner, target, secondSaved.revision)).toBe('removed')
  expect((await listCommentDrafts(f.fs, other)).items).toHaveLength(1)
})

test('rejects noncanonical and unscoped targets instead of attaching legacy text', async () => {
  const f = fixture()
  for (const bad of ['', 'https://hyper.media/hm/' + target, 'hm://' + target, target + '?v=x', target + '#block']) {
    expect(() => saveCommentDraft(f.fs, owner, draft(bad))).toThrow()
  }
  expect(() => listCommentDrafts(f.fs, '')).toThrow()
  expect(await listCommentDrafts(f.fs, owner)).toEqual({owner, items: [], incomplete: false})
})


test('erasing all text removes the draft without clearing other documents', async () => {
  const f = fixture()
  await saveCommentDraft(f.fs, owner, draft(target, 'first'))
  const remaining = await saveCommentDraft(f.fs, owner, draft(second, 'second'))
  await saveCommentDraft(f.fs, owner, draft(target, '  '))
  expect(await getCommentDraft(f.fs, owner, target)).toBeNull()
  expect((await listCommentDrafts(f.fs, owner)).items).toEqual([remaining])
})
