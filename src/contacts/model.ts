import {mediaUrl, shortId} from '../read/ids'

export type ContactRow = {
  id: string
  publicName: string
  contactName: string
  avatar: string
  shortId: string
  displayName: string
}

export type PublicAccount = {id: string; name: string; icon: string}

export function contactRows(
  server: string,
  scope: 'saved' | 'all',
  accounts: Iterable<PublicAccount>,
  names: ReadonlyMap<string, string>,
): ContactRow[] {
  const rows: ContactRow[] = []
  for (const {id, name, icon} of accounts) {
    const contactName = names.get(id) ?? ''
    const short = shortId(id)
    rows.push({
      id,
      publicName: name,
      contactName,
      avatar: mediaUrl(server, icon, 'S'),
      shortId: short,
      displayName: (scope === 'saved' ? contactName || name : name) || short,
    })
  }
  rows.sort((a, b) => {
    const byName = a.displayName.toLowerCase().localeCompare(b.displayName.toLowerCase())
    return byName || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  })
  return rows
}
