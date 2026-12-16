import {h} from './ink.mjs'
import {Text} from './theme.mjs'

export function lineGutter(number, digits) {
  return String(number ?? '').padStart(digits) + ' '
}

export function wrapSpans(sdk, spans, width) {
  const limit = Math.max(1, width)
  const rows = []
  let row = []
  let used = 0
  for (const span of spans) {
    const clean = sdk.sanitizeLine(span.text)
    if (!clean) continue
    let chunk = ''
    for (const ch of clean) {
      const w = sdk.charWidth(ch.codePointAt(0))
      if (used > 0 && used + w > limit) {
        if (chunk) {row.push({text: chunk, style: span.style}); chunk = ''}
        rows.push(row)
        row = []
        used = 0
      }
      chunk += ch
      used += w
    }
    if (chunk) row.push({text: chunk, style: span.style})
  }
  if (row.length || !rows.length) rows.push(row)
  return rows
}

export function renderSpanElements(spans) {
  if (!spans.length) return ' '
  return spans.map((s, idx) => s.style ? h(Text, {key: idx, ...s.style}, s.text) : s.text)
}

export function spanRow(spans) {
  return {plain: spans.map(span => span.text).join(''),
    styled: h(Text, {wrap: 'truncate-end'}, ...renderSpanElements(spans))}
}
