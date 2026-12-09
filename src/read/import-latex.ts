import {importMarkdown, MAX_MARKDOWN_IMPORT_BYTES, type MarkdownImportResult} from './import-markdown'

export const MAX_LATEX_IMPORT_BYTES = MAX_MARKDOWN_IMPORT_BYTES
const notices = {
  'latex-literal': 'Unsupported LaTeX was kept as literal text, not evaluated.',
  'latex-unclosed': 'An unfinished LaTeX environment was closed at the end of the file.',
  'latex-options': 'LaTeX layout and package options were not imported.',
} as const
export type LatexImportResult = Omit<MarkdownImportResult, 'warnings'> & {
  warnings: Array<MarkdownImportResult['warnings'][number] | {code: keyof typeof notices; message: string}>
}

// Only our own structure may become Markdown. In particular, literal LaTeX
// containing Markdown image syntax, fences, HTML or frontmatter must stay text.
const prose = (s: string) => s.replace(/[!-\/:-@\[-`{-~]/g, (c) => `&#${c.charCodeAt(0)};`)
function fence(s: string, minimum: number) {
  for (const run of s.matchAll(/`+/g)) minimum = Math.max(minimum, run[0].length + 1)
  return '`'.repeat(minimum)
}
function uncomment(s: string) {
  let escaped = false
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '%' && !escaped) return s.slice(0, i)
    escaped = !escaped && s[i] === '\\'
  }
  return s
}

/** Line-oriented subset, not a TeX interpreter. No macro expansion, package
 * loading, include resolution, shell escape, or attachment lookup. */
export function importLatex(source: string, filename = ''): LatexImportResult {
  if (source.length > MAX_LATEX_IMPORT_BYTES || new TextEncoder().encode(source).length > MAX_LATEX_IMPORT_BYTES)
    throw new Error('LaTeX imports are limited to 256 KiB.')
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\p{Surrogate}]/u.test(source)) throw new Error('Invalid LaTeX text.')
  const lines = source
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
  if (lines.length > 3000) throw new Error('Too many LaTeX lines.')
  const warnings = new Set<keyof typeof notices>()
  const out: string[] = []
  let size = 0
  const put = (line: string) => {
    size += line.length + 1
    if (size > MAX_MARKDOWN_IMPORT_BYTES) throw new Error('Converted LaTeX exceeds the Markdown import limit.')
    out.push(line)
  }
  // Only flat arguments. Unknown commands/groups cause the entire line to be
  // escaped rather than interpreting recognizable commands inside a definition.
  function inline(s: string) {
    const tokens =
      /[^\\{}$]+|\\([%&#_${}])|\\(textbf|emph|textit|texttt|url|includegraphics(?:\[[^\]{}\\]*\])?)\{([^{}\\]*)\}|\\href\{([^{}\\]*)\}\{([^{}\\]*)\}/gy
    const parts: string[] = []
    while (tokens.lastIndex < s.length) {
      const t = tokens.exec(s)
      if (!t) {
        warnings.add('latex-literal')
        return prose(s)
      }
      const image = t[2]?.startsWith('includegraphics')
      if (t[4] !== undefined || t[2] === 'url' || image) {
        if (image && t[2] !== 'includegraphics') warnings.add('latex-options')
        const url = t[4] ?? t[3]!
        // Invalid destinations still go through the Markdown importer's policy
        // and warnings; never interpolate an argument into the syntax unescaped.
        const dest = url && !/[\s<>\\]/u.test(url) ? url.replaceAll('&', '&amp;') : './'
        parts.push(`${image ? '!' : ''}[${prose(t[5] ?? url)}](<${dest}>)`)
      } else if (t[2] === 'texttt') {
        const mark = fence(t[3]!, 1)
        parts.push(`${mark} ${t[3]} ${mark}`)
      } else if (t[2]) {
        const mark = t[2] === 'textbf' ? '**' : '*'
        parts.push(`${mark}${prose(t[3]!)}${mark}`)
      } else parts.push(prose(t[1] ?? t[0]))
    }
    return parts.join('')
  }
  const lists: string[] = []
  let title = ''
  for (let i = 0; i < lines.length; i++) {
    const line = uncomment(lines[i]!).trim()
    if (!line && lines[i]!.trim().startsWith('%')) continue
    if (/^\\(?:begin\{document\}|end\{document\}|maketitle)$/.test(line)) continue
    if (/^\\(?:documentclass|usepackage)(?:\[[^\]]*\])?\{[^{}]*\}$/.test(line)) {
      warnings.add('latex-options')
      continue
    }
    const heading = /^\\(title|section|subsection|subsubsection)\*?\{(.+)\}$/.exec(line)
    if (heading && !lists.length) {
      if (heading[1] === 'title' && !title) {
        title = heading[2]!.trim().replace(/\\([%&#_${}])/g, '$1')
        if (/[\\{}$]/.test(title)) warnings.add('latex-literal')
      } else {
        const level = heading[1] === 'subsubsection' ? 3 : heading[1] === 'subsection' ? 2 : 1
        put(`\n${'#'.repeat(level)} ${inline(heading[2]!)}\n`)
      }
      continue
    }
    const code = /^\\begin\{(verbatim|lstlisting)\}$/.exec(line)
    if (code) {
      const start = ++i
      while (i < lines.length && lines[i]!.trim() !== `\\end{${code[1]}}`) i++
      if (i === lines.length) warnings.add('latex-unclosed')
      const body = lines.slice(start, i).join('\n')
      const mark = fence(body, 3)
      const indent = '   '.repeat(lists.length)
      put(`\n${indent}${mark}\n${indent}${body.replaceAll('\n', '\n' + indent)}\n${indent}${mark}\n`)
      continue
    }
    const list = /^\\(begin|end)\{(itemize|enumerate)\}$/.exec(line)
    if (list?.[1] === 'begin') {
      if (lists.length >= 8) throw new Error('LaTeX lists are nested too deeply.')
      if (!lists.length) put('')
      lists.push(list[2]!)
      continue
    }
    if (list?.[1] === 'end' && lists.at(-1) === list[2]) {
      lists.pop()
      if (!lists.length) put('')
      continue
    }
    const item = lists.length && /^\\item(?:\s+(.*)|$)/.exec(line)
    if (item)
      put('   '.repeat(lists.length - 1) + (lists.at(-1) === 'enumerate' ? '1. ' : '- ') + inline(item[1] ?? ''))
    else put((line ? '   '.repeat(lists.length) : '') + inline(line))
  }
  if (lists.length) warnings.add('latex-unclosed')
  // Explicit title prevents a section from disappearing into the document name.
  title ||=
    filename
      .split(/[\\/]/)
      .pop()
      ?.replace(/\.(?:tex|latex)$/i, '') || 'Untitled'
  if (title.length > 512 || /[\p{Cc}\p{Surrogate}]/u.test(title)) throw new Error('Invalid or oversized LaTeX title.')
  const result = importMarkdown(`---\ntitle: ${JSON.stringify(title)}\n---\n${out.join('\n')}`)
  return {...result, warnings: [...result.warnings, ...[...warnings].map((code) => ({code, message: notices[code]}))]}
}
