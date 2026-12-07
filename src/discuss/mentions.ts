import {CID} from 'multiformats/cid'
import {parseSeedAddress, planSeedRead} from '../read/address'
import {api, SeedError, siteConfig} from '../read/client'
import {hmUrl, mediaUrl, refOf, shortId, siteUrlParts} from '../read/ids'

export type MentionRow = {kind: 'account' | 'document'; label: string; origin: string; icon: string; href: string}

const LIMIT = 12
const modes = ['account', 'document'] as const
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
const profileHref = (uid: string) => `${hmUrl(uid)}/:profile`
const versionQuery = (version: string) => `?v=${encodeURIComponent(version)}`

// MentionCandidates includes contextual suggestions even for nonempty queries; like the desktop
// picker, match against the title, public name, contact petname or path before displaying results.
function matchTier(query: string, uid: string, labels: string[]): number {
  if (!query) return 0
  const id = uid.toLowerCase()
  let tier = id === query ? 0 : id.startsWith(query) ? 1 : Infinity
  const tokens = query.split(/\s+/)
  for (const value of labels) {
    if (!value || value === uid) continue
    const label = value.toLowerCase()
    if (label === query) return 0
    if (label.startsWith(query)) tier = Math.min(tier, 1)
    else if (tokens.every((token) => label.includes(token))) tier = Math.min(tier, 2)
  }
  return tier
}

/** The server applies the selected account's issued contact names. No device keys or store data are sent. */
export async function searchMentions(
  server: string,
  account: string,
  query: string,
  _store: any,
): Promise<MentionRow[]> {
  server = server.replace(/\/+$/, '')
  query = query.trim()
  const needle = query.toLowerCase()
  const results = await Promise.all(
    modes.map(async (mode) => {
      const candidates = await api(server, 'MentionCandidates', {
        mode,
        query,
        perspectiveAccountUid: account || undefined,
      })
      if (!Array.isArray(candidates)) throw new SeedError('The server sent something unreadable.')
      return candidates
        .flatMap((candidate): {row: MentionRow; tier: number}[] => {
          const id = candidate?.id
          const uid = text(id?.uid)
          if (candidate?.type !== mode || !uid) return []
          const title = text(candidate.title)
          const icon = mediaUrl(server, text(candidate.icon), 'S')
          if (mode === 'account') {
            const petname = text(candidate.petname)
            const name = text(candidate.publicName)
            const tier = matchTier(needle, uid, [title, petname, name])
            const label = petname || title || name || shortId(uid)
            const origin = name && name !== label ? name : shortId(uid)
            return [{tier, row: {kind: mode, label, origin, icon, href: profileHref(uid)}}]
          }
          const path = id.path
          const version = text(id.version)
          if (!version || !Array.isArray(path) || !path.every((part) => typeof part === 'string')) return []
          const tier = matchTier(needle, uid, [title, path.join('/')])
          const label = title || path.at(-1) || 'Home document'
          const origin = [shortId(uid), ...path.slice(0, -1)].join(' / ')
          const href = `${hmUrl(refOf(uid, path))}${versionQuery(version)}&l`
          return [{tier, row: {kind: mode, label, origin, icon, href}}]
        })
        .filter(({tier}) => Number.isFinite(tier))
        .sort((a, b) => a.tier - b.tier || a.row.label.localeCompare(b.row.label))
    }),
  )
  const rows = new Map<string, MentionRow>()
  for (const {row} of results.flat()) {
    // A document's identity is its path, not its current head.
    const key = row.href.split('?')[0]!
    if (!rows.has(key)) rows.set(key, row)
    if (rows.size === LIMIT) break
  }
  return [...rows.values()]
}

function sameVersion(expected: string, actual: unknown): boolean {
  if (typeof actual !== 'string') return false
  if (expected === actual) return true
  const canonical = (v: string) =>
    v
      .split('.')
      .map((head) => CID.parse(head).toString())
      .sort()
      .join('.')
  return canonical(expected) === canonical(actual)
}

/** Resolve a pasted Seed target, not a generic web link preview. Keep the original version and fragment on the wire. */
export async function resolveMention(server: string, href: string): Promise<MentionRow | null> {
  href = href.trim()
  if (!/^(hm|https?):\/\//i.test(href)) return null
  const address = parseSeedAddress(href)
  try {
    let plan = planSeedRead(address)
    if (plan.kind === 'resolve-site' || (plan.kind === 'web' && siteUrlParts(href))) {
      const origin = plan.origin
      const config = await siteConfig(origin)
      plan = planSeedRead(address, {origin, uid: config.registeredAccountUid ?? null})
    }
    if (plan.kind !== 'read') return null
    const {target, fragment, rawQuery, rawFragment} = plan.address
    const {uid} = plan
    const origin = plan.origin ?? server.replace(/\/+$/, '')
    if (target.kind === 'view' && target.view.name === 'profile' && !target.path.length && !target.view.args.length) {
      if (target.version.kind !== 'latest' || fragment) return null
      const account = await api(origin, 'Account', {id: uid})
      if (account?.type !== 'account') return null
      const canonicalUid = text(account.id?.uid) || uid
      return {
        kind: 'account',
        label: text(account.metadata?.name) || shortId(canonicalUid),
        origin: shortId(canonicalUid),
        icon: mediaUrl(origin, text(account.metadata?.icon), 'S'),
        href: profileHref(canonicalUid),
      }
    }
    if (target.kind !== 'publication' && target.kind !== 'resource') return null
    const path = target.path
    const base = hmUrl(refOf(uid, path))
    const version = target.version.kind === 'latest' ? '' : target.version.value
    // ResourceMetadata only looks up the latest head, even if its ID includes a version.
    // A cited head is fetched as a pin for the label, without the block or the latest marker.
    const resource = await api(origin, 'Resource', {id: base + (version ? versionQuery(version) : '')})
    const doc = resource?.document
    const pathString = path.length ? `/${path.join('/')}` : ''
    if (
      resource?.type !== 'document' ||
      !doc ||
      (doc.account !== undefined && doc.account !== uid) ||
      (doc.path !== undefined && doc.path !== pathString) ||
      (version && !sameVersion(version, doc.version))
    )
      return null
    return {
      kind: 'document',
      label: text(doc.metadata?.name) || path.at(-1) || 'Home document',
      origin: [shortId(uid), ...path.slice(0, -1)].join(' / '),
      icon: mediaUrl(origin, text(doc.metadata?.icon), 'S'),
      href: base + (rawQuery === null ? '' : `?${rawQuery}`) + (rawFragment === null ? '' : `#${rawFragment}`),
    }
  } catch {
    return null
  }
}
