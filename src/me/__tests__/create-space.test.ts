import {decode} from '@ipld/dag-cbor'
import {describe, expect, test} from 'bun:test'
import {cidFromBytes, principalToString, signerFromKeyPair, verifyBlob} from '../../crypto/index'
import {
  commitSpaceAttempt,
  newSpaceDraft,
  prepareSpaceAttempt,
  spaceAttributes,
  type SpaceAttempt,
  type SpaceRoot,
  type SpaceTarget,
} from '../create-space'

const draft = {...newSpaceDraft, name: 'My home'}
const signer = signerFromKeyPair(new Uint8Array(32).fill(7))
const target = {account: principalToString(signer.principal), server: 'https://seed.test'}
const attempt: SpaceAttempt = {target, version: 'ours', blobs: []}
const absent = {kind: 'absent'} as const
const ours = {kind: 'document', version: 'ours'} as const
const theirs = {kind: 'document', version: 'theirs'} as const

function fixture(
  reads: Array<SpaceRoot | Error>,
  writeResult: 'created' | 'exists' | Error = 'created',
) {
  const calls: string[] = []
  let runningTarget: SpaceTarget | null = target
  const ports = {
    currentTarget: () => runningTarget,
    async readRoot(actual: SpaceTarget) {
      expect(actual).toEqual(target)
      calls.push('read')
      const result = reads.shift()
      if (result === undefined || result instanceof Error) throw result ?? new Error('unexpected read')
      return result
    },
    async createIfAbsent(actual: SpaceAttempt) {
      expect(actual).toBe(attempt)
      calls.push('create')
      if (writeResult instanceof Error) throw writeResult
      return writeResult
    },
  }
  return {ports, calls, changeTarget: (next: SpaceTarget | null) => (runningTarget = next)}
}

describe('space setup', () => {
  test('keeps the shared form defaults, nested theme key and optional image mappings', () => {
    expect(Object.fromEntries(spaceAttributes(draft, {}).map(({key, value}) => [key.join('.'), value]))).toEqual({
      name: 'My home', contentWidth: 'M', showConversations: true, showActivity: true,
      showOutline: true, showDocumentBrowser: true, showCollectionControls: true, 'theme.headerLayout': '',
    })
    const attrs = spaceAttributes(
      {...draft, headerLayout: 'center', contentWidth: 'L', showActivity: false},
      {cover: 'cover', logo: 'logo', favicon: 'favicon'},
    )
    expect(Object.fromEntries(attrs.map(({key, value}) => [key.join('.'), value]))).toMatchObject({
      contentWidth: 'L', showActivity: false, 'theme.headerLayout': 'Center',
      cover: 'ipfs://cover', seedExperimentalLogo: 'ipfs://logo', icon: 'ipfs://favicon',
    })
    for (const name of ['', '   ', 'x'.repeat(61)]) expect(() => spaceAttributes({...draft, name}, {})).toThrow()
  })

  test('signs only the selected root and writes no body', async () => {
    const now = 1_790_000_000_000
    await expect(prepareSpaceAttempt({...target, account: 'another'}, draft, {}, now, signer)).rejects.toThrow('cannot sign')
    const prepared = await prepareSpaceAttempt(target, draft, {}, now, signer)
    const [genesis, change, ref] = prepared.blobs
    expect(prepared.blobs.every(({data}) => verifyBlob(data))).toBe(true)
    expect(prepared.version).toBe(change.cid)
    expect(prepared.blobs.every(({cid, data}) => cidFromBytes(data).toString() === cid)).toBe(true)
    expect(decode<any>(genesis.data)).toMatchObject({type: 'Change', ts: 0})
    expect(decode<any>(change.data).body.ops.map((op: {type: string}) => op.type)).toEqual(['SetAttributes'])
    const claim = decode<any>(ref.data)
    expect(claim.path ?? '').toBe('')
    expect(principalToString(claim.signer)).toBe(target.account)
    expect(claim.space).toBeUndefined()
    expect(claim.genesisBlob.toString()).toBe(genesis.cid)
    expect(claim.heads.map(String)).toEqual([prepared.version])
    expect(claim.generation).toBe(1)
  })

  test('fails closed on unknown root, document or redirect without writing', async () => {
    for (const [root, kind] of [[new Error('offline'), 'check-failed'], [theirs, 'exists'], [{kind: 'redirect'}, 'exists']] as const) {
      const f = fixture([root])
      expect(await commitSpaceAttempt(attempt, f.ports)).toEqual({kind})
      expect(f.calls).toEqual(['read'])
    }
  })

  test('checks the target again after the root request returns', async () => {
    const f = fixture([absent])
    const pending = commitSpaceAttempt(attempt, f.ports)
    f.changeTarget({...target, server: 'https://other.test'})
    expect(await pending).toEqual({kind: 'target-changed'})
    expect(f.calls).toEqual(['read'])
  })

  test('reconciles a lost response by signed version without rewriting on a later retry', async () => {
    const f = fixture([absent, ours, ours], new Error('timeout'))
    for (let i = 0; i < 2; i++) {
      expect(await commitSpaceAttempt(attempt, f.ports)).toEqual({kind: 'created', version: 'ours'})
    }
    expect(f.calls).toEqual(['read', 'create', 'read', 'read'])
  })

  test('does not claim someone else’s root or presume success from the response alone', async () => {
    const conflict = fixture([absent, theirs], 'exists')
    expect(await commitSpaceAttempt(attempt, conflict.ports)).toEqual({kind: 'exists'})
    const invisible = fixture([absent, new Error('offline')])
    expect((await commitSpaceAttempt(attempt, invisible.ports)).kind).toBe('unconfirmed')
  })
})
