import type {DocumentOperation} from '../crypto/change'
import {parseSeedAddress} from './address'

export const spaceGeneralKeys = ['showConversations', 'showActivity', 'showDocumentBrowser', 'showCollectionControls'] as const
export type SpaceGeneralKey = (typeof spaceGeneralKeys)[number]
export type SpaceGeneral = Record<SpaceGeneralKey, boolean>
export type SpaceWidth = 'S' | 'M' | 'L'
export type SpaceLink = {id: string; text: string; link: string}
type DocumentMetadata = Partial<SpaceGeneral> & {name?: string; icon?: string; layout?: string; contentWidth?: SpaceWidth; showOutline?: boolean; theme?: {headerLayout?: string}}
type Navigation = {children?: {block?: {type?: string; id?: string; text?: string; link?: string}}[]}
export type SpaceSettingsHome = {metadata?: DocumentMetadata; detachedBlocks?: {navigation?: Navigation}}
export type SpaceNavigation = {headerLayout: '' | 'Center'; contentWidth: SpaceWidth; showOutline: boolean; links: SpaceLink[]}

export function readSpaceGeneral(metadata?: DocumentMetadata): SpaceGeneral {
  return {
    showConversations: metadata?.showConversations !== false,
    showActivity: metadata?.showActivity !== false,
    showDocumentBrowser: metadata?.showDocumentBrowser !== false,
    showCollectionControls: metadata?.showCollectionControls !== false,
  }
}

export function readSpaceNavigation(home: SpaceSettingsHome): SpaceNavigation {
  const metadata = home.metadata
  const width = metadata?.contentWidth
  const children = home.detachedBlocks?.navigation?.children
  return {
    headerLayout: metadata?.theme?.headerLayout === 'Center' ? 'Center' : '',
    contentWidth: width === 'S' || width === 'L' ? width : 'M',
    showOutline: metadata?.showOutline !== false,
    links: (Array.isArray(children) ? children : []).flatMap((node) => {
      const block = node?.block
      if (block?.type !== 'Link' || typeof block.id !== 'string' || !block.id) return []
      return [{id: block.id, text: typeof block.text === 'string' ? block.text : '', link: typeof block.link === 'string' ? block.link : ''}]
    }),
  }
}

export function resolveSpaceDisplay(page?: DocumentMetadata, home?: DocumentMetadata) {
  return {
    contentWidth: home?.contentWidth ?? page?.contentWidth,
    showOutline: (home?.showOutline ?? page?.showOutline) !== false,
    showActivity: page?.showActivity !== false && home?.showActivity !== false,
  }
}

export function spaceWebLink(input: string): string | null {
  const value = input.trim()
  if (!/^https?:\/\//i.test(value)) return null
  try {
    const url = new URL(value)
    return url.hostname && !url.username && !url.password ? value : null
  } catch {
    return null
  }
}

export function isUsableSpaceLink(item: SpaceLink): boolean {
  return Boolean(item.text.trim() && (spaceWebLink(item.link) || parseSeedAddress(item.link).kind === 'seed'))
}

function sameLinks(a: readonly SpaceLink[], b: readonly SpaceLink[]): boolean {
  return a.length === b.length && a.every((item, i) => {
    const other = b[i]!
    return item.id === other.id && item.text === other.text && item.link === other.link
  })
}

export type SpaceSettingsDraft =
  | {section: 'general'; base: SpaceGeneral; draft: SpaceGeneral}
  | {section: 'navigation'; base: SpaceNavigation; draft: SpaceNavigation}

/** Compare only dirty fields with the latest root; unrelated revisions never get copied into the new change. */
export function planSpaceSettings(home: SpaceSettingsHome, settings: SpaceSettingsDraft) {
  const conflicts: string[] = []
  const attrs: {key: string[]; value: string | boolean}[] = []
  const ops: DocumentOperation[] = []
  function changed<T>(key: string, base: T, draft: T, latest: T, equal: (a: T, b: T) => boolean = Object.is) {
    if (equal(base, draft) || equal(draft, latest)) return false
    if (!equal(base, latest)) {
      conflicts.push(key)
      return false
    }
    return true
  }
  if (settings.section === 'general') {
    const latest = readSpaceGeneral(home.metadata)
    for (const key of spaceGeneralKeys) {
      if (changed(key, settings.base[key], settings.draft[key], latest[key])) attrs.push({key: [key], value: settings.draft[key]})
    }
  } else {
    const latest = readSpaceNavigation(home)
    const {base, draft} = settings
    for (const key of ['headerLayout', 'contentWidth', 'showOutline'] as const) {
      if (changed(key, base[key], draft[key], latest[key])) {
        attrs.push({key: key === 'headerLayout' ? ['theme', key] : [key], value: draft[key]})
      }
    }
    if (changed('links', base.links, draft.links, latest.links, sameLinks)) {
      const old = new Map(latest.links.map((item) => [item.id, item]))
      const ids = new Set(draft.links.map((item) => item.id))
      if (
        ids.size !== draft.links.length || ids.has('navigation') || ids.has('') ||
        draft.links.some((item) => !old.has(item.id) && !isUsableSpaceLink(item))
      ) throw new Error('The bar links contain an invalid destination or duplicate identifier.')
      if (!home.detachedBlocks?.navigation) ops.push({type: 'ReplaceBlock', block: {id: 'navigation', type: 'Group'}})
      const removed = latest.links.filter(({id}) => !ids.has(id)).map(({id}) => id)
      if (removed.length) ops.push({type: 'DeleteBlocks', blocks: removed})
      for (const item of draft.links) {
        const existing = old.get(item.id)
        if (!existing || existing.text !== item.text || existing.link !== item.link) {
          if (!isUsableSpaceLink(item)) throw new Error('Enter a valid link destination and name.')
          ops.push({type: 'ReplaceBlock', block: {type: 'Link', ...item}})
        }
      }
      // One contiguous move puts the authored list in order under the detached Group, not in Home's body.
      if (draft.links.length) ops.push({type: 'MoveBlocks', parent: 'navigation', blocks: [...ids]})
    }
  }
  if (attrs.length) ops.unshift({type: 'SetAttributes', attrs})
  return {conflicts, ops: conflicts.length ? [] : ops}
}
