import {Box, h, ThemeProvider, useTheme} from './ink.mjs'
import {parsePatch} from '../../utils/workspace-patch.ts'
import {Text} from './theme.mjs'
import {detectLanguage, guessLanguage, highlightLines} from './syntax.mjs'
import {lineGutter, renderSpanElements, wrapSpans} from './spans.mjs'

const signs = {
  added: {text: '+ ', style: {tone: 'diffAdd.fg', bold: true}, background: 'diffAdd.bg'},
  removed: {text: '- ', style: {tone: 'diffDel.fg', bold: true}, background: 'diffDel.bg'},
  context: {text: '  '},
}
const previewLimit = 6
function styleSide(rows, language) {
  if (!language || !rows.length) return
  const tokens = highlightLines(rows.map(row => row.text).join('\n'), language)
  for (let i = 0; i < rows.length; i++) rows[i].spans = tokens[i]
}

function highlightHunk(rows, oldLanguage, newLanguage) {
  styleSide(rows.filter(row => row.kind !== 'added' && Object.hasOwn(signs, row.kind)), oldLanguage)
  styleSide(rows.filter(row => row.kind !== 'removed' && Object.hasOwn(signs, row.kind)), newLanguage)
}

export function patchDiff(text, receiptFiles) {
  let files
  try {files = parsePatch(text)} catch {return {patch: [], preview: [], added: 0, removed: 0}}
  const patch = [], preview = []
  let added = 0, removed = 0
  const multi = files.length > 1
  for (const [fileIndex, file] of files.entries()) {
    const language = detectLanguage(file.path)
    const locations = receiptFiles?.[fileIndex]?.hunks
    if (multi) {
      const header = {kind: 'header', text: file.path}
      patch.push(header)
      if (preview.length < previewLimit) preview.push(header)
    }
    for (const [hunkIndex, hunk] of file.hunks.entries()) {
      const location = locations?.[hunkIndex]
      let oldOffset = 0, nextOffset = 0, minus = 0, plus = 0
      const relative = hunk.rows.map(row => {
        const line = row.text.replace(/\r/g, ' ')
        const old = row.kind !== 'added' ? ++oldOffset : undefined
        const next = row.kind !== 'removed' ? ++nextOffset : undefined
        if (row.kind === 'removed') minus++
        if (row.kind === 'added') plus++
        return {kind: row.kind, text: line, old, next}
      })
      highlightHunk(relative, language, language)
      added += plus
      removed += minus
      const room = previewLimit - preview.length
      let oldRows = Math.min(minus, Math.max(Math.ceil(room / 2), room - plus))
      let newRows = Math.min(plus, room - oldRows)
      for (const line of relative) {
        const row = {
          ...line,
          old: location && line.old ? location.old + line.old - 1 : undefined,
          next: location && line.next ? location.next + line.next - 1 : undefined,
        }
        patch.push(row)
        if (row.kind === 'removed' && oldRows) {preview.push(row); oldRows--}
        if (row.kind === 'added' && newRows) {preview.push(row); newRows--}
      }
    }
  }
  return {patch, preview: patch.length <= previewLimit ? patch : preview, added, removed}
}

export function renderPatch(sdk, text, width, fenced = false, hint) {
  const lines = sdk.sanitizeMultiline(text).split('\n')
  if (lines.at(-1) === '') lines.pop()
  let indent = 0
  if (fenced && lines.every(line => !line || line.startsWith(' '))) {
    for (const line of lines) if (line.trim()) {
      const spaces = line.length - line.trimStart().length
      indent = indent ? Math.min(indent, spaces) : spaces
    }
  }
  let old, next, oldEnd = 0, nextEnd = 0
  const rows = []
  let start = 0, oldFile, newFile
  function finishHunk() {
    if (start === rows.length) return
    const hunk = rows.slice(start)
    const language = oldFile || newFile ? undefined : hint || guessLanguage(hunk)
    highlightHunk(hunk, detectLanguage(oldFile || newFile) || language, detectLanguage(newFile || oldFile) || language)
    start = rows.length
  }
  for (const raw of lines) {
    const line = raw.slice(indent)
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (hunk) {
      finishHunk()
      old = Number(hunk[1]); next = Number(hunk[3])
      oldEnd = old + Number(hunk[2] ?? 1); nextEnd = next + Number(hunk[4] ?? 1)
      rows.push({kind: 'hunk', text: raw})
      start = rows.length
    } else if (line.startsWith('diff --git ') || (!oldEnd && !nextEnd || old >= oldEnd && next >= nextEnd) && /^(--- |\+\+\+ )/.test(line)) {
      finishHunk()
      if (line.startsWith('diff --git ')) oldFile = newFile = undefined
      else {
        const file = line.slice(4).split('\t')[0].replace(/^"|"$/g, '')
        if (line.startsWith('--- ')) {oldFile = file; newFile = undefined}
        else newFile = file
      }
      old = next = undefined
      oldEnd = nextEnd = 0
      rows.push({kind: 'header', text: raw})
      start = rows.length
    } else {
      const kind = line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : line.startsWith(' ') ? 'context' : undefined
      if (kind) rows.push({kind, text: line.slice(1),
        old: kind !== 'added' && old !== undefined ? old++ : undefined, next: kind !== 'removed' && next !== undefined ? next++ : undefined})
      else rows.push({kind: line.startsWith('\\') ? 'annotation' : 'header', text: raw})
    }
  }
  finishHunk()
  return diffRows(sdk, rows, width)
}

function DiffRow({kind, gutter, spans}) {
  const {diff} = useTheme()
  return h(Box, {height: 1, flexShrink: 0, backgroundColor: diff.colors[signs[kind].background]},
    h(ThemeProvider, {theme: diff},
      h(Text, {wrap: 'truncate-end'}, h(Text, {tone: 'muted'}, gutter), ...renderSpanElements(spans))))
}

export function diffDigits(rows) {
  let max = 0
  for (const row of rows) max = Math.max(max, row.next ?? row.old ?? 0)
  return Math.max(2, String(max).length)
}

export function diffRows(sdk, rows, width, preview, digits = diffDigits(rows)) {
  const out = []
  for (const row of preview ?? rows) {
    if (!Object.hasOwn(signs, row.kind)) {
      for (const [i, plain] of sdk.wrapPlain(row.text, width).entries()) {
        out.push({plain, joinBefore: i ? '' : '\n', styled: h(Text, {wrap: 'truncate-end', tone: row.kind === 'hunk' ? 'info' : 'text', bold: row.kind === 'header'}, plain || ' ')})
      }
      continue
    }
    const gutter = lineGutter(row.next ?? row.old, digits)
    const marker = signs[row.kind]
    const source = row.spans ?? [{text: row.text}]
    const wrapped = wrapSpans(sdk, source, width - gutter.length - marker.text.length)
    for (let i = 0; i < wrapped.length; i++) {
      const prefix = i ? ' '.repeat(gutter.length + marker.text.length) : gutter + marker.text
      const spans = wrapped[i]
      out.push({plain: prefix + spans.map(s => s.text).join(''), contentStart: i ? prefix.length : gutter.length, copyGap: i ? undefined : gutter.length + 1,
        joinBefore: i ? '' : '\n', styled: h(DiffRow, {kind: row.kind, gutter: i ? prefix : gutter, spans: i ? spans : [marker, ...spans]})})
    }
  }
  return out
}
