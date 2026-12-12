import type {Sources} from '../../app.contract.d.ts'
import {canWriteHost, loadHostTool, loadHostTools, openToolHost} from './host-tools'
import {fetchDocPage, fetchDocument} from './load'

// Each answer echoes its visit owner; Exact can show its previous answer while new arguments load.
export const hostToolSources: Partial<Sources> = {
  readHostTools: async ([owner, server, address, account, kind, _epoch, shownVersion]) => {
    const blank = {owner, ref: '', server: '', writable: false, listed: [], unlisted: [], directoryError: false, error: ''}
    if (!owner || !server || !address) return blank
    try {
      const host = await openToolHost(server, address, fetchDocument, shownVersion || undefined)
      if (host.kind !== kind) return {...blank, error: 'Could not load the tools host.'}
      const [tools, writable] = await Promise.all([
        loadHostTools(host.server, host.ref, host.refs, fetchDocument),
        canWriteHost(host.server, host.ref, account, host.historical),
      ])
      return {...blank, ...tools, ref: host.ref, server: host.server, writable}
    } catch {
      return {...blank, error: 'Could not load the tools host.'}
    }
  },
  readHostToolAgain: async ([owner, server, hostRef, previous]) => ({
    owner,
    row: await loadHostTool(server, hostRef, previous.url, fetchDocument, previous),
  }),
  readAgentToolPage: async ([owner, server, address, _epoch]) => {
    if (!owner || !server || !address) return {owner, pages: []}
    const page = await fetchDocPage(server, address)
    return {owner, pages: [page]}
  },
}
