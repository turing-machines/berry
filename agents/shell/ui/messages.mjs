import {Anser, h} from './ink.mjs'
import {Surface, Text} from './theme.mjs'
import {diffDigits, diffRows} from './diff.mjs'
import {codeBlockRenderer} from './highlight.mjs'
import {spanRow, wrapSpans} from './spans.mjs'

// The SDK lays out Markdown in SGR. Decode its System style back into roles
// once per row, so retained history can repaint without parsing or wrapping again.
let systemMarkdown
function markdownLayout(sdk) {
  if (!systemMarkdown) {
    const system = sdk.systemTheme
    const tones = new Map(Object.entries(system.fg).map(([tone, sgr]) =>
      [Anser.ansiToJson(sgr + 'x', {remove_empty: true})[0].fg, tone]))
    systemMarkdown = {style: system.markdown, tones}
  }
  return systemMarkdown
}

function plainRows(sdk, text, width) {
  return sdk.sanitizeMultiline(text).split('\n').flatMap(line => sdk.wrapPlain(line, width)
    .map((plain, i) => ({plain, joinBefore: i ? '' : '\n'})))
}

export function textRows(sdk, text, width, markdown) {
  if (!markdown) return plainRows(sdk, text, width).map(row => ({...row, styled: h(Text, {wrap: 'truncate-end'}, row.plain || ' ')}))
  const {style, tones} = markdownLayout(sdk)
  const rows = sdk.renderMarkdown(text, width, style, codeBlockRenderer(sdk, width))
  return rows.map(row => {
    if (typeof row.styled !== 'string') return row
    const spans = Anser.ansiToJson(row.styled, {remove_empty: true})
    return {...row, styled: h(Text, {wrap: 'truncate-end'}, ...spans.map(({content, fg, decorations}, key) =>
      h(Text, {key, tone: tones.get(fg), bold: decorations.includes('bold'), italic: decorations.includes('italic'),
        underline: decorations.includes('underline'), strikethrough: decorations.includes('strikethrough')}, content)))}
  })
}

function shadedPadRow() {
  return {plain: '', styled: h(Surface, {height: 1, flexShrink: 0}, h(Text, null, ' '))}
}

function userRows(sdk, text, width, first = true, last = true) {
  const inner = Math.max(1, width - 2)
  const wrapped = plainRows(sdk, text, inner)
  return [
    ...(first ? [shadedPadRow()] : []),
    ...wrapped.map(({plain, joinBefore}) => ({
      plain: ' ' + plain, contentStart: 1, joinBefore,
      styled: h(Surface, {height: 1, flexShrink: 0},
        h(Text, {wrap: 'truncate-end'}, ' ' + plain)),
    })),
    ...(last ? [shadedPadRow()] : []),
  ]
}

export function shortId(id) {
  return String(id || '').replace(/^sha256:/, '').slice(0, 12)
}

export function formatDuration(ms) {
  if (typeof ms !== 'number' || ms < 0) return ''
  return ms < 1000 ? ms + 'ms' : (ms / 1000).toFixed(1) + 's'
}

export function formatCompactCount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return ''
  const n = Math.floor(value)
  if (n < 1000) return String(n)
  const units = [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']]
  for (let i = 0; i < units.length; i++) {
    const [unit, suffix] = units[i]
    if (n < unit) continue
    const scaled = n / unit
    const rounded = scaled >= 100 ? Math.round(scaled) : Math.round(scaled * 10) / 10
    if (rounded >= 1000 && i > 0) return '1' + units[i - 1][1]
    return (Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)) + suffix
  }
  return String(n)
}

export function formatTokenUsage(usage) {
  if (!usage || typeof usage.inputTokens !== 'number' || typeof usage.outputTokens !== 'number') return ''
  const parts = ['↑' + formatCompactCount(usage.inputTokens) + ' ↓' + formatCompactCount(usage.outputTokens)]
  if (typeof usage.lastInputTokens === 'number' && usage.lastInputTokens > 0) {
    const cap = typeof usage.lastInputCapacity === 'number' && usage.lastInputCapacity > 0
      ? '/' + formatCompactCount(usage.lastInputCapacity) : ''
    parts.push('ctx ' + formatCompactCount(usage.lastInputTokens) + cap)
  }
  if (typeof usage.cachedTokens === 'number' && usage.cachedTokens > 0 && usage.inputTokens > 0) {
    parts.push(Math.round(usage.cachedTokens * 100 / usage.inputTokens) + '% cached')
  }
  return parts.join(' · ')
}

const toolLabel = {tone: 'tool', bold: true}
const toolDetail = {tone: 'muted'}

function callSpans(message, result) {
  const verb = message.status === 'running' ? message.activeVerb : message.verb
  const spans = [{text: verb, style: toolLabel}]
  if (message.target) spans.push({text: ' ' + message.target, style: toolDetail})
  if (result && message.status !== 'failed') {
    if (message.terminalId) spans.push({text: ' · View ' + shortId(message.terminalId), style: {tone: 'link', underline: true}})
    if (message.added) spans.push({text: ' +' + message.added, style: {tone: 'diffAdd.fg'}})
    if (message.removed) spans.push({text: ' -' + message.removed, style: {tone: 'diffDel.fg'}})
    if (message.detail) spans.push({text: ' · ' + message.detail, style: toolDetail})
  }
  return spans
}

export function treePrefix(depth) {
  return depth ? '  '.repeat(depth) + '└ ' : ''
}

function toolRows(sdk, message, width, folds, grouped = false, digits) {
  const branch = treePrefix(grouped ? 1 : 0)
  const continuation = ' '.repeat(branch.length)
  const failed = message.status === 'failed'
  const marker = failed ? '✗ ' : grouped ? '' : '• '
  const prefix = branch + marker
  const indent = continuation + ' '.repeat(marker.length)
  const rows = wrapSpans(sdk, callSpans(message, true), width - prefix.length).map((line, i) =>
    spanRow([{text: i ? indent : branch, style: toolDetail}, {text: i ? '' : marker, style: toolLabel}, ...line]))
  if (message.terminalId) {
    const target = {terminalId: message.terminalId}
    for (const row of rows) row.toggle = target
  } else if (failed && message.detail) {
    const left = continuation + '    '
    for (const line of sdk.wrapPlain(message.detail, Math.max(1, width - left.length))) {
      rows.push(spanRow([{text: left + line, style: toolDetail}]))
    }
  } else if (!failed && message.patch) {
    const toggle = 'diff:' + message.call
    const open = !folds || folds.has(toggle)
    const hidden = message.patch.length - message.preview.length
    const lines = diffRows(sdk, message.patch, width, open ? undefined : message.preview, digits)
    for (const row of lines) rows.push(row)
    if (hidden && folds) {
      const label = open ? '− Show less' : '+ ' + hidden + (hidden === 1 ? ' more line' : ' more lines')
      rows.push(spanRow([{text: continuation + '  ' + label, style: {tone: 'link', bold: true}}]))
      for (const row of rows) row.toggle = toggle
    }
  }
  return rows
}

// Consecutive ordinary calls fold together. Edits form a separate, initially open tree.
function groupRows(sdk, messages, start, end, width, folds) {
  const first = messages[start], latest = messages[end - 1]
  const edits = Boolean(first.patch)
  const toggle = edits ? 'collapse:' + first.call : first.call
  const open = edits !== folds.has(toggle)
  let failed = 0, digits = 2
  for (let i = start; i < end; i++) {
    if (messages[i].status === 'failed') failed++
    if (edits && open) digits = Math.max(digits, diffDigits(messages[i].patch))
  }
  const summary = [{text: (open ? '▾ ' : '▸ ') + (end - start) + (edits ? ' file edits' : ' tool calls'), style: toolLabel}]
  if (failed) summary.push({text: ' · ' + failed + ' failed', style: {tone: 'error'}})
  if (!open) summary.push({text: ' · ', style: toolDetail}, ...callSpans(latest, false))
  const rows = [{...spanRow(summary), toggle}]
  if (open) {
    for (let i = start; i < end; i++) {
      if (edits && i > start) rows.push({plain: '', styled: ''})
      for (const row of toolRows(sdk, messages[i], width, folds, true, digits)) rows.push(row)
    }
  }
  return rows
}

export function messageRows(sdk, message, width, folds) {
  const {text, role} = message
  if (role === 'user') return userRows(sdk, text, width)
  if (role === 'tool') return toolRows(sdk, message, width, folds)
  if (role === 'notice') return sdk.sanitizeMultiline(text).split('\n').flatMap(line => sdk.wrapStyled(line, width))
    .map(({plain, joinBefore}) => ({plain, joinBefore, styled: h(Text, {wrap: 'truncate-end', dimColor: true}, plain || ' ')}))
  return textRows(sdk, text, width, true)
}

function sameGroup(a, b) {
  return a.role === 'tool' && b.role === 'tool' && Boolean(a.patch) === Boolean(b.patch)
}

export function messageLayout(sdk, state, folds) {
  const {messages: committed, pending} = state
  let previousWidth, previousVersion = -1, count = 0, lastStart = 0, lastMessage = 0, last, lastText
  const rows = []
  return (width, version) => {
    const messages = state.deliveryError ? committed.concat(pending, state.deliveryError)
      : pending.length ? committed.concat(pending) : committed
    const canAppend = width === previousWidth && version === previousVersion
      && count <= messages.length && (!count || messages[count - 1] === last)
    if (!canAppend) {
      rows.length = count = 0
      previousWidth = width
      previousVersion = version
    } else if (count && (last.text !== lastText || count < messages.length &&
      (sameGroup(last, messages[count]) || last.role === 'user' && messages[count].role === 'user'))) {
      count = lastMessage
      rows.length = lastStart
    }
    while (count < messages.length) {
      lastMessage = count
      lastStart = rows.length
      if (count) rows.push({plain: '', styled: '', position: messages[count].position, line: -1})
      const start = count
      const message = messages[count++]
      if (message.role === 'user') {
        let item = message
        for (;;) {
          const first = item === message
          const end = count === messages.length || messages[count].role !== 'user'
          const block = userRows(sdk, item.text, width, first, end)
          for (const [i, row] of block.entries()) rows.push({...row, position: item.position, line: first ? i : i + 1})
          if (end) break
          item = messages[count++]
        }
      } else {
        while (count < messages.length && sameGroup(message, messages[count])) count++
        const block = count > start + 1 ? groupRows(sdk, messages, start, count, width, folds) : messageRows(sdk, message, width, folds)
        for (const [i, row] of block.entries()) rows.push({...row, position: message.position, line: i})
      }
      last = messages[count - 1]
      lastText = last.text
    }
    return rows
  }
}
