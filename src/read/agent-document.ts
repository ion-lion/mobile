// Public agent presentation. This module has no runtime client, viewer or signer.
import {parseSeedAddress, type SeedReference} from './address'
import {linkTarget, refOf} from './ids'
import type {HMBlockNode} from './markdown'

// Named live panes only accept plain, current path selectors. A pinned version,
// fragment, or panel selector never falls through to a live pane.
const liveViews = ['sessions', 'triggers', 'memory', 'access', 'settings'] as const
export function agentViewOf(address: SeedReference): string {
  const {target} = address
  return target.kind === 'view' && target.view.placement === 'path' &&
    target.view.args.length === 0 && target.version.kind === 'latest' &&
    address.rawQuery === null && address.rawFragment === null
    ? liveViews.find((name) => name === target.view.name) ?? ''
    : ''
}

const kinds = ['Tool', 'Page', 'Trigger', 'App'] as const
export type AgentCard = {id: string; title: string; href: string; kind: typeof kinds[number]}

/** Only the signed parent's direct child Card embeds may appear here. A directory response supplies
 * presentation metadata, never membership, and cannot point the card outside the signed parent. */
export function agentCards(server: string, uid: string, path: string[], content: HMBlockNode[], results: unknown): {cards: AgentCard[]; blocks: Set<string>} {
  const candidates = new Map<string, {kind: AgentCard['kind']; title: string}>()
  for (const result of Array.isArray(results) ? results : []) {
    const child = result?.id?.path
    if (result?.id?.uid !== uid || !Array.isArray(child) || child.length !== path.length + 1 ||
      !path.every((part, i) => part === child[i]) || result.redirectInfo ||
      (result.type !== undefined && result.type !== 'document') ||
      [2, 'PRIVATE', 'RESOURCE_VISIBILITY_PRIVATE'].includes(result.visibility)) continue
    const slug = child[path.length]
    const kind = kinds.find((kind) => result.metadata?.type === `hm://hyper.media/${kind.toLowerCase()}`)
    if (typeof slug !== 'string' || !kind || candidates.has(slug)) continue
    const title = typeof result.metadata?.name === 'string' && result.metadata.name.trim() ? result.metadata.name : slug
    candidates.set(slug, {kind, title})
  }
  const ordered = new Map<string, AgentCard>()
  const blocks = new Set<string>()
  for (const {block, children} of content) {
    if (children?.length || block.type !== 'Embed' || block.attributes?.view !== 'Card' || !block.link || !block.id) continue
    const address = parseSeedAddress(block.link)
    if (address.kind !== 'seed' || address.source.kind !== 'account' || address.source.uid !== uid ||
      address.rawQuery !== null || address.rawFragment !== null ||
      (address.target.kind !== 'publication' && address.target.kind !== 'resource')) continue
    const child = address.target.path
    if (child.length !== path.length + 1 || !path.every((part, i) => part === child[i])) continue
    const item = candidates.get(child[path.length]!)
    if (!item) continue
    const id = refOf(uid, child)
    blocks.add(block.id)
    if (!ordered.has(id)) ordered.set(id, {
      id, title: item.title, kind: item.kind,
      href: linkTarget(`hm://${uid}/${child.map(encodeURIComponent).join('/')}`, server),
    })
  }
  return {cards: kinds.flatMap((kind) => [...ordered.values()].filter((c) => c.kind === kind)), blocks}
}
