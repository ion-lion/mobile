import {expect, test} from 'bun:test'
import {importLatex, MAX_LATEX_IMPORT_BYTES} from '../import-latex'

test('preserves title, section hierarchy, lists, marks and safe media', () => {
  const r = importLatex(String.raw`\documentclass{article}
\title{Field Notes}
\begin{document}
\section{One}
\begin{itemize}
\item \textbf{${'😀'}} \href{https://example.org/a?x=1&y=2}{site}
\begin{enumerate}
\item \texttt{code}
\end{enumerate}
\end{itemize}
\subsection{Photo}
\includegraphics[width=4cm]{https://example.org/cat.jpg}
\end{document}`)
  expect(r.title).toBe('Field Notes')
  const one = r.blocks[0]!
  expect(one.block).toMatchObject({type: 'Heading', text: 'One'})
  const list = one.children![0]!
  expect(list.block.attributes?.childrenType).toBe('Unordered')
  expect(list.children![0]!.block.annotations).toMatchObject([
    {type: 'Bold', ends: [1]},
    {type: 'Link', link: 'https://example.org/a?x=1&y=2'},
  ])
  const nested = list.children![0]!.children![0]!
  expect(nested.block.attributes?.childrenType).toBe('Ordered')
  expect(nested.children![0]!.block.annotations).toMatchObject([{type: 'Code'}])
  expect(one.children![1]!.children![0]!.block).toMatchObject({type: 'Image', link: 'https://example.org/cat.jpg'})
})

test('unsupported commands, Markdown syntax and math stay literal; local sources are not resolved', () => {
  const raw = String.raw`\input{secret} ![oops](https://elsewhere.org)`
  const r = importLatex(
    [raw, '', '$20', '', '\\includegraphics{../cat.png}', '', '\\href{file:///secret}{no}'].join('\n'),
    'dir/note.tex',
  )
  expect(r.title).toBe('note')
  expect(r.blocks.map(({block}) => block.text)).toEqual([raw, '$20', '../cat.png', 'no'])
  expect(r.blocks.every(({block}) => block.type === 'Paragraph' && !block.annotations?.length)).toBe(true)
  expect(r.warnings.map((w) => w.code).sort()).toEqual(['latex-literal', 'unsafe-image', 'unsafe-link'])
})

test('preserves verbatim indentation, fences and comments even at EOF', () => {
  const r = importLatex('100\\% yes % comment\n\\begin{verbatim}\n  a%\n```\n\\input{x}')
  expect(r.blocks.map(({block}) => [block.type, block.text])).toEqual([
    ['Paragraph', '100% yes'],
    ['Code', '  a%\n```\n\\input{x}'],
  ])
  expect(r.warnings.map((w) => w.code)).toContain('latex-unclosed')
})

test('rejects oversized source, intermediate form, excessive lines/nesting, and invalid text', () => {
  for (const s of [
    'é'.repeat(MAX_LATEX_IMPORT_BYTES / 2 + 1),
    '.'.repeat(60000),
    '\n'.repeat(3001),
    '\\begin{enumerate}\n'.repeat(9),
    'bad\uD800',
  ])
    expect(() => importLatex(s)).toThrow()
})
