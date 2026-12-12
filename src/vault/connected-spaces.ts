import {accountIdFromSeed, type State} from '../crypto'

/** Project only web-session metadata; never expose the vault account, seed, or general capability grants. */
export function projectConnectedSpaces(state: State, uid: string) {
  const account = state.accounts.find((candidate) => accountIdFromSeed(candidate.seed) === uid)
  if (!account) return []
  const date = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium'})
  return account.delegations
    .flatMap((session) => {
      let site: URL
      try {
        site = new URL(session.clientId)
        if (site.protocol !== 'https:' && site.protocol !== 'http:') return []
      } catch {
        return []
      }
      return [{
        id: String(session.capability.cid),
        host: site.host,
        // Mirrors Seed hmauth.createDelegation; the vault snapshot does not store the capability label.
        label: `Session key for ${site.origin}`,
        date: Number.isFinite(new Date(session.createTime).getTime()) ? date.format(session.createTime) : 'Date unavailable',
        created: session.createTime,
      }]
    })
    .sort((a, b) => b.created - a.created || a.id.localeCompare(b.id))
    .map(({created: _created, ...row}) => row)
}
