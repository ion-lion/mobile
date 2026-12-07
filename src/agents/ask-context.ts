import {pageContextInfo, pageContextPart} from './page-context-wire'

export function prepareAskContext(
  kind: string, address: string, title: string, block: string, blockLabel: string,
  raw: string, selected: string, start: number, end: number, epoch: number,
): {epoch: number; label: string; payload: string} {
  let url = address
  let detail = ''
  if (kind === 'seed' && /^[\w.-]+$/.test(block)) {
    url += `#${block}`
    detail = blockLabel
    // Exact reports UTF-16. Seed anchors use code points. Only project offsets when the
    // rendered offsets provably match the source; fall back to a block for transformed markup.
    const plain = !/[\\`*_~[\]<>!&\r\n]/.test(raw)
    if (plain && selected && Number.isSafeInteger(start) && Number.isSafeInteger(end) &&
        start >= 0 && start < end && end <= raw.length && raw.slice(start, end) === selected &&
        !/^[\uDC00-\uDFFF]/.test(raw.slice(start)) && !/^[\uDC00-\uDFFF]/.test(raw.slice(end))) {
      url += `[${Array.from(raw.slice(0, start)).length}:${Array.from(raw.slice(0, end)).length}]`
      const excerpt = Array.from(selected.trim())
      if (excerpt.length) detail = `“${excerpt.slice(0, 48).join('')}${excerpt.length > 48 ? '…' : ''}”`
    }
  }
  try {
    const line = pageContextPart(JSON.stringify({kind, url}))
    const disclosed = pageContextInfo(line?.lines)
    if (disclosed) return {
      epoch,
      label: kind === 'web' ? `Web page · ${disclosed}` : `About: ${title}${detail ? ` · ${detail}` : ''}`,
      payload: JSON.stringify({kind, url: disclosed}),
    }
  } catch {
    // A draft with no shareable reference can still ask a plain question.
  }
  return {epoch, label: '', payload: ''}
}
