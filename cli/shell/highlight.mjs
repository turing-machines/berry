import {h} from './ink.mjs'
import {Text} from './theme.mjs'
import {highlightLines, resolveLanguage} from './syntax.mjs'
import {renderPatch} from './diff.mjs'
import {lineGutter, spanRow, wrapSpans} from './spans.mjs'

// Highlight code into height-1 Ink elements with aligned line numbers (Document viewer).
export function highlightCodeRows(sdk, text, language, width) {
  if (language === 'diff') return renderPatch(sdk, text, width)
  const lines = highlightLines(text, language)
  const gutterDigits = Math.max(2, String(lines.length).length)
  const gutterWidth = gutterDigits + 3
  const contentWidth = Math.max(1, width - gutterWidth)
  const out = []
  for (let i = 0; i < lines.length; i++) {
    const wrapped = wrapSpans(sdk, lines[i], contentWidth)
    for (let k = 0; k < wrapped.length; k++) {
      const prefix = lineGutter(k ? undefined : i + 1, gutterDigits) + '│ '
      out.push({...spanRow([{text: prefix, style: {dimColor: true}}, ...wrapped[k]]), contentStart: prefix.length, joinBefore: k ? '' : '\n'})
    }
  }
  return out
}

// Soft wraps preserve source columns for selection in frontmatter and fenced code.
export function codeBlockRenderer(sdk, width) {
  let previousLanguage
  return (tag, code, fenced) => {
    const language = resolveLanguage(tag)
    const label = (tag || '').trim().split(/\s+/)[0]
    const rows = []
    if (fenced && label) {
      rows.push({
        plain: label,
        styled: h(Text, {wrap: 'truncate-end', dimColor: true}, label),
      })
    }
    if (language === 'diff') {
      for (const row of renderPatch(sdk, code, width, true, resolveLanguage(tag.trim().split(/\s+/)[1]) || previousLanguage)) rows.push(row)
      return rows
    }
    previousLanguage = language
    const header = language === 'markdown' && sdk.frontmatter(code)
    const lines = header ? highlightLines(header.source, 'yaml').concat(header.body ? highlightLines(header.body, language) : [])
      : highlightLines(code, language)
    const contentWidth = Math.max(1, width)
    for (const spans of lines) {
      const wrapped = wrapSpans(sdk, spans, contentWidth)
      for (const [k, segs] of wrapped.entries()) rows.push({...spanRow(segs), joinBefore: k ? '' : '\n'})
    }
    return rows
  }
}
