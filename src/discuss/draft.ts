import type {CommentMention} from './logic'

type Chip = Omit<CommentMention, 'token'> & {source: string}

/** Editor atoms are local to this draft. Only registered atoms present in the source can notify. */
export function commentDraftForPost(source: string, chips: Chip[]): {text: string; mentions: CommentMention[]} {
  const bySource = new Map(chips.map((chip) => [chip.source, chip]))
  const used = new Set(source)
  const mentions = new Map<string, CommentMention>()
  let next = 0xe000
  const text = source.replace(/\[link\]\(seed-mention:\d+\)/g, (atom) => {
    const chip = bySource.get(atom)
    if (!chip) return atom
    const existing = mentions.get(atom)
    if (existing) return existing.token
    while (next <= 0xf8ff && used.has(String.fromCharCode(next))) next++
    if (next > 0xf8ff) return chip.label
    const token = String.fromCharCode(next++)
    mentions.set(atom, {kind: chip.kind, label: chip.label, href: chip.href, token})
    return token
  })
  return {text, mentions: [...mentions.values()]}
}
