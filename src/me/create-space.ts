import {
  cidFromBytes,
  createChange,
  createChangeOps,
  createHomeGenesisChange,
  createVersionRef,
  principalToString,
  toHMSigner,
  yieldCryptoTurn,
  type AnySigner,
} from '../crypto/index'

export type SpaceDraft = {
  name: string
  headerLayout: 'horizontal' | 'center'
  contentWidth: 'S' | 'M' | 'L'
  showActivity: boolean
}

export const newSpaceDraft: Readonly<SpaceDraft> = {
  name: '',
  headerLayout: 'horizontal',
  contentWidth: 'M',
  showActivity: true,
}

export type SpaceImageCids = {cover?: string; logo?: string; favicon?: string}

/** Match createSpaceMetadata in Seed's desktop and web setup form. */
export function spaceAttributes(draft: SpaceDraft, images: SpaceImageCids) {
  if (!draft.name.trim() || draft.name.length > 60) throw new Error('Enter a space name of 1–60 characters.')
  const attribute = (key: string[], value: string | boolean) => ({key, value})
  const attrs = [
    attribute(['name'], draft.name),
    attribute(['contentWidth'], draft.contentWidth),
    attribute(['showConversations'], true),
    attribute(['showActivity'], draft.showActivity),
    attribute(['showOutline'], true),
    attribute(['showDocumentBrowser'], true),
    attribute(['showCollectionControls'], true),
    attribute(['theme', 'headerLayout'], draft.headerLayout === 'center' ? 'Center' : ''),
  ]
  if (images.cover) attrs.push(attribute(['cover'], `ipfs://${images.cover}`))
  if (images.logo) attrs.push(attribute(['seedExperimentalLogo'], `ipfs://${images.logo}`))
  if (images.favicon) attrs.push(attribute(['icon'], `ipfs://${images.favicon}`))
  return attrs
}

export type SpaceTarget = Readonly<{server: string; account: string}>
export type SpaceAttempt = {
  target: SpaceTarget
  version: string
  blobs: Array<{cid: string; data: Uint8Array}>
}

/** Sign a metadata-only first home Change. Preparing it has no network side effects. */
export async function prepareSpaceAttempt(
  target: SpaceTarget,
  draft: SpaceDraft,
  images: SpaceImageCids,
  timestampMs: number,
  signer: AnySigner,
): Promise<SpaceAttempt> {
  const attrs = spaceAttributes(draft, images)
  const account = principalToString(await toHMSigner(signer).getPublicKey())
  if (target.account !== account) throw new Error('The current identity cannot sign for this space.')
  const genesis = await createHomeGenesisChange(signer)
  await yieldCryptoTurn()
  const {unsignedBytes, ts} = createChangeOps({
    ops: [{type: 'SetAttributes', attrs}],
    genesisCid: genesis.cid,
    deps: [genesis.cid],
    depth: 1,
    timestampMs,
  })
  const change = await createChange(unsignedBytes, signer)
  await yieldCryptoTurn()
  const version = change.cid.toString()
  const ref = await createVersionRef(
    {space: account, path: '', genesis: genesis.cid.toString(), version, generation: 1, timestampMs: Number(ts)},
    signer,
  )
  return {
    target: {...target},
    version,
    blobs: [
      {cid: genesis.cid.toString(), data: genesis.bytes},
      {cid: version, data: change.bytes},
      ...ref.blobs.map(({data}) => ({cid: cidFromBytes(data).toString(), data})),
    ],
  }
}

export type SpaceRoot = {kind: 'absent'} | {kind: 'redirect' | 'tombstone'} | {kind: 'document'; version: string}

type SpaceCommitPorts = {
  currentTarget(): SpaceTarget | null
  /** Fresh, unpinned lookup. Throws on permission, transport and unknown responses. */
  readRoot(target: SpaceTarget): Promise<SpaceRoot>
  /** Must atomically enforce root absence at commit. Do not implement using PublishBlobs. */
  createIfAbsent(attempt: SpaceAttempt): Promise<'created' | 'exists'>
}

export type SpaceCommitResult =
  | {kind: 'created'; version: string}
  | {kind: 'exists' | 'target-changed' | 'check-failed'}
  | {kind: 'unconfirmed'; reason: string}

/** Keep the same signed attempt for reconciliation and retries; never regenerate it on timeout. */
export async function commitSpaceAttempt(attempt: SpaceAttempt, ports: SpaceCommitPorts): Promise<SpaceCommitResult> {
  const matchesTarget = () => {
    const current = ports.currentTarget()
    return current?.account === attempt.target.account && current.server === attempt.target.server
  }
  const seen = (root: SpaceRoot): SpaceCommitResult | undefined => {
    if (root.kind === 'absent') return
    if (root.kind === 'document' && root.version === attempt.version) return {kind: 'created', version: attempt.version}
    return {kind: 'exists'}
  }

  if (!matchesTarget()) return {kind: 'target-changed'}
  let root: SpaceRoot
  try {
    root = await ports.readRoot(attempt.target)
  } catch {
    return {kind: 'check-failed'}
  }
  if (!matchesTarget()) return {kind: 'target-changed'}
  const before = seen(root)
  if (before) return before

  let reason = 'The home has not been confirmed yet.'
  let conflict = false
  try {
    conflict = (await ports.createIfAbsent(attempt)) === 'exists'
  } catch (err) {
    reason = err instanceof Error ? err.message : String(err)
  }
  // A lost response can still mean the write landed. Only the exact signed head counts.
  let after: SpaceCommitResult | undefined
  try {
    after = seen(await ports.readRoot(attempt.target))
  } catch {
    // Keep the attempt even if the reconciliation read fails too.
  }
  if (!matchesTarget()) return {kind: 'target-changed'}
  return after ?? (conflict ? {kind: 'exists'} : {kind: 'unconfirmed', reason})
}
