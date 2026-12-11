import {expect, spyOn, test} from 'bun:test'
import {sources} from '../sources'
import {listKeys, saveKey} from '../../identity/index'
import {keyPairFromMnemonic, keyPairFromPrivateKey} from '../../crypto/index'

const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const OTHER = 'parrot midnight lion defense ski senior trouble slice chase spot history awkward'
const memory = () => {
  const data = new Map<string, string>()
  return {
    get: (k: string) => data.get(k) ?? null,
    set: (k: string, v: string) => {
      data.set(k, v)
    },
    forget: (k: string) => {
      data.delete(k)
    },
  }
}
const importIdentity = sources.meImportIdentity as any

test('import normalizes key names before storing and checking uniqueness', async () => {
  const s = memory()
  expect((await importIdentity([WORDS, ' alice ', 1], s)).ok).toBe(true)
  expect(listKeys(s)[0]!.name).toBe('alice')
  expect((await importIdentity([OTHER, 'alice', 2], s)).ok).toBe(false)
})

test('reimporting the same identity and name is idempotent', async () => {
  const s = memory()
  expect((await importIdentity([WORDS, 'alice', 1], s)).ok).toBe(true)
  expect((await importIdentity([WORDS, 'alice', 2], s)).ok).toBe(true)
  expect(listKeys(s)).toHaveLength(1)
  expect(listKeys(s)[0]!.createdAt).toBe(1)
})

test('concurrent mnemonic imports cannot reserve the same key name twice', async () => {
  const s = memory()
  const results = await Promise.all([importIdentity([WORDS, 'alice', 1], s), importIdentity([OTHER, 'alice', 2], s)])
  expect(results.filter((r) => r.ok)).toHaveLength(1)
  expect(listKeys(s)).toHaveLength(1)
})

test('create rejects key-file input as an invalid recovery phrase with a normal reply', async () => {
  const s = memory()
  expect(await (sources.meCreateIdentity as any)(['{}', '', 1], s)).toEqual({
    ok: false,
    error: 'The recovery phrase is not valid.',
    value: '',
  })
})

test('removal keeps a valid current identity or selects the oldest remaining identity', () => {
  const s = memory()
  const a = keyPairFromMnemonic(WORDS),
    b = keyPairFromPrivateKey(new Uint8Array(32).fill(7)),
    c = keyPairFromPrivateKey(new Uint8Array(32).fill(8))
  saveKey(s, a, 'a', 3)
  saveKey(s, b, 'b', 1)
  saveKey(s, c, 'c', 2)
  expect((sources.meRemoveIdentity as any)([c.accountId, a.accountId], s).value).toBe(a.accountId)
  expect((sources.meRemoveIdentity as any)([a.accountId, a.accountId], s).value).toBe(b.accountId)
  expect((sources.meRemoveIdentity as any)([b.accountId, b.accountId], s).value).toBe('')
})

test('removing an identity while No identity is chosen keeps No identity', () => {
  const s = memory()
  const a = keyPairFromMnemonic(WORDS),
    b = keyPairFromPrivateKey(new Uint8Array(32).fill(7))
  saveKey(s, a, 'a', 1)
  saveKey(s, b, 'b', 2)
  expect((sources.meRemoveIdentity as any)([b.accountId, ''], s).value).toBe('')
})

test('Me server and profile reads give Exact native transport their requested deadlines', async () => {
  const deadlines: unknown[] = []
  const mocked = spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    deadlines.push((init as any)?.exactTimeout)
    return Response.json({registeredAccountUid: 'site'})
  })
  try {
    await (sources.meCheckServer as any)(['https://deadline.test'])
    await (sources.meProfileNames as any)(['https://deadline.test', ['alice']])
    expect(deadlines).toEqual([10000, 8000])
  } finally {
    mocked.mockRestore()
  }
})

// Ion's review of #13 at a888095: create and import each carry their own request record. Two overlapping requests
// from different visits and signers complete with their own records, never the other's, so app.contract's guard
// (reply visit == current visit and reply signer == current signer) can only ever adopt a key from its own form.
test('overlapping create and import replies carry their own visit and signer', async () => {
  const s = memory()
  const [created, imported] = await Promise.all([
    (sources.meCreateIdentity as any)([WORDS, 'phone', 1, '7', ''], s),
    importIdentity([OTHER, 'laptop', 2, '9', 'z6MkSigner'], s),
  ])
  expect(created).toMatchObject({ok: true, visit: '7', signer: ''})
  expect(imported).toMatchObject({ok: true, visit: '9', signer: 'z6MkSigner'})
  // The guard app.contract applies to each completion, with the person now on visit 9 having chosen No identity:
  const adopts = (r: {visit: string; signer: string}, here: string, current: string) => r.visit === here && r.signer === current
  expect(adopts(created, '9', '')).toBe(false) // the create left its form (visit 7)
  expect(adopts(imported, '9', '')).toBe(false) // the import's signer changed to No identity
  expect(adopts(imported, '9', 'z6MkSigner')).toBe(true) // only its own form and signer
  // Both keys are saved either way.
  expect(listKeys(s)).toHaveLength(2)
})
