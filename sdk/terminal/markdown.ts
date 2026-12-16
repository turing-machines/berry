import {frontmatter} from '../../utils/markdown.ts'
import {tableGap, tableUnderline} from './table.ts'
import {ANSI_RESET, charWidth, displayWidth, padRight, sanitizeMultiline} from './text.ts'
import type {TranscriptRow} from './transcript.ts'

export {frontmatter}

type Link = {start: number; end: number; href: string} // zero-based, half-open terminal columns
export type StyledRow<S = string> = TranscriptRow<never, S> & Readonly<{links?: readonly Link[]; anchor?: string}>
type Span = {text: string; sgr: string; href?: string | undefined; annotation?: true}

export type MarkdownStyle = Readonly<{
  text: string
  muted: string
  heading: string
  link: string
  linkUrl: string
  code: string
  codeBlock: string
  codeBlockBorder: string
  quote: string
  quoteBorder: string
  hr: string
  listBullet: string
}>

const BOLD = '\x1b[1m'
const ITALIC = '\x1b[3m'
const UNDERLINE = '\x1b[4m'
const STRIKE = '\x1b[9m'

const defaultStyle: MarkdownStyle = Object.freeze({
  text: '\x1b[38;2;229;229;231m',
  muted: '\x1b[38;2;128;128;128m',
  heading: '\x1b[38;2;205;154;34m',
  link: '\x1b[38;2;105;173;208m',
  linkUrl: '\x1b[38;2;102;102;102m',
  code: '\x1b[38;2;167;152;215m',
  codeBlock: '\x1b[38;2;104;183;141m',
  codeBlockBorder: '\x1b[38;2;128;128;128m',
  quote: '\x1b[38;2;128;128;128m',
  quoteBorder: '\x1b[38;2;105;173;208m',
  hr: '\x1b[38;2;128;128;128m',
  listBullet: '\x1b[38;2;105;173;208m',
})

const ANSI_RE = /\x1b\[[0-9;]*m/g
const TABLE_DELIM_RE = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/
const HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*#*$/
const HR_RE = /^ {0,3}(?:(\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$/
const LIST_RE = /^( *)([-+*]|\d{1,9}[.)])[ \t]+(?:\[([ xX])\][ \t]+)?(.*)$/

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '')
}

// Wrap one ANSI-styled string to `width` display columns while preserving active
// SGR across line breaks and returning aligned `{styled, plain}` rows.
export function wrapStyled(styled: string, width: number): StyledRow[] {
  const spans: Span[] = []
  let start = 0, sgr = ''
  for (const match of styled.matchAll(ANSI_RE)) {
    if (match.index > start) spans.push({text: styled.slice(start, match.index), sgr})
    sgr = match[0] === ANSI_RESET ? '' : sgr + match[0]
    start = match.index + match[0].length
  }
  if (start < styled.length) spans.push({text: styled.slice(start), sgr})
  return wrapSpans(spans, width)
}

function wrapSpans(spans: readonly Span[], width: number): StyledRow[] {
  const limit = Math.max(1, width)
  const units = []
  for (const span of spans) for (const ch of span.text) units.push({ch, sgr: span.sgr, href: span.href, w: charWidth(ch.codePointAt(0)!)})
  if (!units.length) return [{styled: '', plain: ''}]
  const rows: StyledRow[] = []
  let pos = 0
  let joinBefore = '\n'
  while (pos < units.length) {
    let end = pos
    let cols = 0
    while (end < units.length && (cols === 0 || cols + units[end]!.w <= limit)) {
      cols += units[end]!.w
      end++
    }
    if (end < units.length) {
      let cut = end
      while (cut > pos && units[cut - 1]!.ch !== ' ') cut--
      if (cut > pos) end = cut
    }
    let out = ''
    let plain = ''
    let cur = '', column = 0
    const links: Link[] = []
    const trimEnd = end < units.length && units[end - 1]!.ch === ' ' ? end - 1 : end
    for (let j = pos; j < trimEnd; j++) {
      const unit = units[j]!
      if (unit.sgr !== cur) {
        out += (cur ? ANSI_RESET : '') + unit.sgr
        cur = unit.sgr
      }
      out += unit.ch
      plain += unit.ch
      if (unit.href && unit.w) {
        const last = links.at(-1)
        if (last?.href === unit.href && last.end === column) last.end += unit.w
        else links.push({start: column, end: column + unit.w, href: unit.href})
      }
      column += unit.w
    }
    if (cur) out += ANSI_RESET
    rows.push({styled: out, plain, joinBefore, ...(links.length && {links})})
    pos = end
    while (pos < units.length && units[pos]!.ch === ' ' && end < units.length) pos++
    joinBefore = ' '.repeat(pos - trimEnd)
  }
  return rows
}

export function renderInline(text: string, style: MarkdownStyle = defaultStyle, base = style.text): string {
  return inlineSpans(text, style, base).map(({text, sgr}) => sgr + text + ANSI_RESET).join('')
}

// The parser assigns style and destination together. Wrapping never needs to
// infer a target from SGR, the printed URL, or the document's source offsets.
function inlineSpans(text: string, style: MarkdownStyle, base: string, href?: string): Span[] {
  const spans: Span[] = []
  let start = 0
  const flush = (end: number) => {if (end > start) spans.push({text: text.slice(start, end), sgr: base, href})}
  let i = 0
  while (i < text.length) {
    const ch = text[i]!
    if (ch === '\\' && i + 1 < text.length && /[\\`*_{}[\]()#+\-.!|~>]/.test(text[i + 1]!)) {
      flush(i)
      start = i + 1
      i += 2
      continue
    }
    if (ch === '`') {
      let ticks = 1
      while (text[i + ticks] === '`') ticks++
      const close = text.indexOf('`'.repeat(ticks), i + ticks)
      if (close > i + ticks) {
        let code = text.slice(i + ticks, close)
        if (code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code)) code = code.slice(1, -1)
        flush(i)
        spans.push({text: code, sgr: style.code, href})
        start = i = close + ticks
        continue
      }
    }
    if (ch === '[') {
      const closeLabel = text.indexOf(']', i + 1)
      if (closeLabel > i + 1 && text[closeLabel + 1] === '(') {
        const closeUrl = text.indexOf(')', closeLabel + 2)
        if (closeUrl > closeLabel + 2) {
          const label = text.slice(i + 1, closeLabel)
          const href = text.slice(closeLabel + 2, closeUrl).trim()
          flush(i)
          spans.push(...inlineSpans(label, style, style.link + UNDERLINE, href))
          const cmpHref = href.startsWith('mailto:') ? href.slice(7) : href
          if (label !== href && label !== cmpHref) spans.push({text: ' (' + href + ')', sgr: style.linkUrl, href, annotation: true})
          start = i = closeUrl + 1
          continue
        }
      }
    }
    if ((text.startsWith('**', i) || text.startsWith('__', i)) && text[i + 2] && text[i + 2] !== ' ') {
      const delim = text.slice(i, i + 2)
      const close = text.indexOf(delim, i + 2)
      if (close > i + 2 && text[close - 1] !== ' ') {
        flush(i)
        spans.push(...inlineSpans(text.slice(i + 2, close), style, base + BOLD, href))
        start = i = close + 2
        continue
      }
    }
    if (text.startsWith('~~', i) && text[i + 2] && text[i + 2] !== ' ' && text[i + 2] !== '~') {
      const close = text.indexOf('~~', i + 2)
      if (close > i + 2 && text[close - 1] !== ' ') {
        flush(i)
        spans.push(...inlineSpans(text.slice(i + 2, close), style, base + STRIKE, href))
        start = i = close + 2
        continue
      }
    }
    if ((ch === '*' || (ch === '_' && (i === 0 || !/\w/.test(text[i - 1]!)))) && text[i + 1] && text[i + 1] !== ' ' && text[i + 1] !== ch) {
      let close = i + 1
      while (close < text.length) {
        if (text[close] === ch && text[close - 1] !== ' ' && text[close - 1] !== '\\' && (ch === '*' || !/\w/.test(text[close + 1] ?? ''))) break
        close++
      }
      if (close < text.length) {
        flush(i)
        spans.push(...inlineSpans(text.slice(i + 1, close), style, base + ITALIC, href))
        start = i = close + 1
        continue
      }
    }
    i++
  }
  flush(i)
  return spans
}

function indentLinks(row: StyledRow, columns: number) {
  return row.links && {links: row.links.map(({start, end, href}) => ({start: start + columns, end: end + columns, href}))}
}

function splitTableRow(line: string): string[] {
  let s = line.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1)
  const cells: string[] = []
  let cur = ''
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') {cur += '|'; i++}
    else if (s[i] === '|') {cells.push(cur.trim()); cur = ''}
    else cur += s[i]
  }
  cells.push(cur.trim())
  return cells
}

function longestWord(plain: string, cap: number): number {
  let best = 1
  for (const w of plain.split(/\s+/)) if (w) best = Math.max(best, displayWidth(w))
  return Math.min(best, cap)
}

function renderTable(rawRows: readonly string[], width: number, style: MarkdownStyle): StyledRow[] {
  const header = splitTableRow(rawRows[0]!)
  const numCols = header.length
  const body = rawRows.slice(2).map(line => {
    const cells = splitTableRow(line)
    while (cells.length < numCols) cells.push('')
    return cells.slice(0, numCols)
  })
  const available = width - (numCols - 1) * tableGap.length
  if (numCols === 0 || available < numCols) {
    return rawRows.flatMap(line => wrapSpans(inlineSpans(line, style, style.text), width))
  }
  const styledHeader = header.map(c => inlineSpans(c, style, style.text + BOLD))
  const styledBody = body.map(row => row.map(c => inlineSpans(c, style, style.text)))
  const nat = new Array<number>(numCols).fill(1)
  const minW = new Array<number>(numCols).fill(1)
  for (let c = 0; c < numCols; c++) {
    const p = styledHeader[c]!.map(s => s.text).join('')
    nat[c] = Math.max(1, displayWidth(p))
    minW[c] = longestWord(p, 30)
  }
  for (const row of styledBody) {
    for (let c = 0; c < numCols; c++) {
      const p = row[c]!.map(s => s.text).join('')
      nat[c] = Math.max(nat[c]!, displayWidth(p))
      minW[c] = Math.max(minW[c]!, longestWord(p, 30))
    }
  }
  let mins = minW.slice()
  let minSum = mins.reduce((a, b) => a + b, 0)
  if (minSum > available) {
    mins = new Array<number>(numCols).fill(1)
    const rem = available - numCols
    const totalW = minW.reduce((s, w) => s + Math.max(0, w - 1), 0)
    let left = rem
    for (let c = 0; c < numCols; c++) {
      const add = totalW > 0 ? Math.floor((Math.max(0, minW[c]! - 1) / totalW) * rem) : 0
      mins[c] = mins[c]! + add
      left -= add
    }
    for (let c = 0; left > 0 && c < numCols; c++, left--) mins[c] = mins[c]! + 1
    minSum = mins.reduce((a, b) => a + b, 0)
  }
  const natSum = nat.reduce((a, b) => a + b, 0)
  let colW: number[]
  if (natSum <= available) {
    colW = nat.map((w, c) => Math.max(w, mins[c]!))
  } else {
    const growPot = nat.reduce((s, w, c) => s + Math.max(0, w - mins[c]!), 0)
    const extra = Math.max(0, available - minSum)
    colW = mins.map((m, c) => m + (growPot > 0 ? Math.floor((Math.max(0, nat[c]! - m) / growPot) * extra) : 0))
    let left = available - colW.reduce((a, b) => a + b, 0)
    while (left > 0) {
      let grew = false
      for (let c = 0; c < numCols && left > 0; c++) {
        if (colW[c]! < nat[c]!) {colW[c] = colW[c]! + 1; left--; grew = true}
      }
      if (!grew) break
    }
  }
  const rows: StyledRow[] = []
  const emitRow = (cells: readonly Span[][], isHeader: boolean) => {
    const wrapped = cells.map((cell, c) => wrapSpans(cell, colW[c]!))
    const height = Math.max(1, ...wrapped.map(w => w.length))
    for (let r = 0; r < height; r++) {
      let s = '', p = '', column = 0
      const links: Link[] = []
      for (let c = 0; c < numCols; c++) {
        const frag = wrapped[c]![r] ?? {styled: '', plain: ''}
        const used = displayWidth(frag.plain)
        const pad = padRight(used, colW[c]!)
        const suffix = c < numCols - 1 ? pad + tableGap : ''
        s += (isHeader ? BOLD : '') + frag.styled + ANSI_RESET + suffix
        p += frag.plain + suffix
        if (frag.links) for (const link of frag.links) links.push({...link, start: column + link.start, end: column + link.end})
        column += used + suffix.length
      }
      rows.push({styled: s, plain: p, ...(links.length && {links})})
    }
  }
  emitRow(styledHeader, true)
  const plain = tableUnderline(colW)
  rows.push({styled: style.muted + plain + ANSI_RESET, plain})
  for (const cells of styledBody) emitRow(cells, false)
  return rows
}

function isTableAt(lines: readonly string[], idx: number): boolean {
  if (idx + 1 >= lines.length) return false
  const head = lines[idx]!, delim = lines[idx + 1]!
  return (head.includes('|') || delim.includes('|')) && TABLE_DELIM_RE.test(delim)
}

function isBlockStart(lines: readonly string[], idx: number): boolean {
  const line = lines[idx]!
  return !line.trim() || FENCE_OPEN_RE.test(line) || HEADING_RE.test(line) || HR_RE.test(line)
    || /^ {0,3}>/.test(line) || LIST_RE.test(line) || isTableAt(lines, idx)
}

export function renderMarkdown<S = string>(text: unknown, width: number, style: MarkdownStyle = defaultStyle,
  renderCode?: (language: string, source: string, fenced: boolean) => readonly TranscriptRow<never, S>[]): StyledRow<string | S>[] {
  const w = Math.max(8, width)
  const normalized = sanitizeMultiline(text)
  if (!normalized.trim()) return []
  const header = frontmatter(normalized)
  const lines = (header ? header.body : normalized).split('\n')
  const out: StyledRow<string | S>[] = []
  const anchors = new Map<string, number>()
  const blank = () => {if (out.length && out[out.length - 1]!.plain !== '') out.push({styled: '', plain: ''})}
  function code(language: string, lines: readonly string[], fenced: boolean) {
    if (renderCode) {
      for (const row of renderCode(language, lines.join('\n'), fenced)) out.push(row)
      return
    }
    const prefix = fenced ? '  ' : ''
    const marker = '```'
    if (fenced) out.push({styled: style.codeBlockBorder + marker + language + ANSI_RESET, plain: marker + language})
    for (const line of lines) {
      for (const part of wrapStyled(style.codeBlock + line + ANSI_RESET, w - prefix.length)) {
        out.push({...part, styled: prefix + part.styled, plain: prefix + part.plain, contentStart: prefix.length})
      }
    }
    if (fenced) out.push({styled: style.codeBlockBorder + marker + ANSI_RESET, plain: marker})
  }
  if (header) code('yaml', header.source.trimEnd().split('\n'), false)

  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    if (!line.trim()) {blank(); i++; continue}

    const fence = FENCE_OPEN_RE.exec(line)
    if (fence) {
      const marker = fence[1]!, lang = fence[2]!.trim()
      const closeRe = new RegExp('^ {0,3}' + marker[0] + '{' + marker.length + ',}[ \\t]*$')
      const codeLines: string[] = []
      i++
      while (i < lines.length && !closeRe.test(lines[i]!)) {codeLines.push(lines[i]!); i++}
      const closed = i < lines.length
      if (closed) i++
      else if (codeLines.length) {
        const last = codeLines[codeLines.length - 1]!
        if (last.length > 0 && last.length < marker.length && last === marker[0]!.repeat(last.length)) codeLines.pop()
      }
      code(lang, codeLines, true)
      if (i < lines.length) blank()
      continue
    }

    const heading = HEADING_RE.exec(line)
    if (heading) {
      const level = heading[1]!.length
      const content = heading[2] ?? ''
      const base = level === 1 ? style.heading + BOLD + UNDERLINE : style.heading + BOLD
      const prefix = level >= 3 ? '#'.repeat(level) + ' ' : ''
      const spans = inlineSpans(content, style, base)
      const slug = spans.filter(s => !s.annotation).map(s => s.text).join('').toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}_ \-]/gu, '').replace(/ /g, '-')
      let anchor = slug
      let n = anchors.get(slug) ?? 0
      while (anchors.has(anchor)) anchor = slug + '-' + ++n
      anchors.set(slug, n)
      anchors.set(anchor, 0)
      if (prefix) spans.unshift({text: prefix, sgr: base})
      const rows = wrapSpans(spans, w)
      rows[0] = {...rows[0]!, anchor}
      out.push(...rows)
      i++
      if (i < lines.length) blank()
      continue
    }

    if (HR_RE.test(line)) {
      const hr = '─'.repeat(Math.min(w, 80))
      out.push({styled: style.hr + hr + ANSI_RESET, plain: hr})
      i++
      if (i < lines.length) blank()
      continue
    }

    if (isTableAt(lines, i)) {
      const tbl = [lines[i]!, lines[i + 1]!]
      i += 2
      while (i < lines.length && lines[i]!.trim() && lines[i]!.includes('|') && !FENCE_OPEN_RE.test(lines[i]!)) {
        tbl.push(lines[i]!)
        i++
      }
      out.push(...renderTable(tbl, w, style))
      if (i < lines.length) blank()
      continue
    }

    if (/^ {0,3}>/.test(line)) {
      const quoted: string[] = []
      while (i < lines.length && /^ {0,3}>/.test(lines[i]!)) {
        quoted.push(lines[i]!.replace(/^ {0,3}> ?/, ''))
        i++
      }
      const quoteWidth = Math.max(1, w - 2)
      const qBase = style.quote + ITALIC
      for (const ql of quoted) {
        if (!ql.trim()) {out.push({styled: style.quoteBorder + '│ ' + ANSI_RESET, plain: '│ '}); continue}
        for (const frag of wrapSpans(inlineSpans(ql, style, qBase), quoteWidth)) {
          out.push({...frag, ...indentLinks(frag, 2), contentStart: frag.joinBefore === undefined || frag.joinBefore === '\n' ? 0 : 2,
            styled: style.quoteBorder + '│ ' + ANSI_RESET + frag.styled, plain: '│ ' + frag.plain})
        }
      }
      if (i < lines.length) blank()
      continue
    }

    const item = LIST_RE.exec(line)
    if (item) {
      const depth = Math.floor(item[1]!.length / 2)
      const indent = '    '.repeat(depth)
      const ordered = /^\d/.test(item[2]!)
      const bullet = ordered ? item[2]! + ' ' : '- '
      const task = item[3] !== undefined ? '[' + (item[3].toLowerCase() === 'x' ? 'x' : ' ') + '] ' : ''
      const marker = bullet + task
      const textParts = [item[4]!]
      i++
      while (i < lines.length && lines[i]!.trim() && !isBlockStart(lines, i)) {
        textParts.push(lines[i]!.trim())
        i++
      }
      const firstPlain = indent + marker
      const contPlain = indent + ' '.repeat(displayWidth(marker))
      const itemWidth = Math.max(1, w - displayWidth(firstPlain))
      const wrapped = wrapSpans(inlineSpans(textParts.join(' '), style, style.text), itemWidth)
      for (let k = 0; k < wrapped.length; k++) {
        out.push({
          ...wrapped[k]!, ...indentLinks(wrapped[k]!, displayWidth(firstPlain)), contentStart: k ? contPlain.length : 0,
          styled: (k === 0 ? indent + style.listBullet + marker + ANSI_RESET : contPlain) + wrapped[k]!.styled,
          plain: (k === 0 ? firstPlain : contPlain) + wrapped[k]!.plain,
        })
      }
      continue
    }

    const para = [line]
    i++
    while (i < lines.length && !isBlockStart(lines, i)) {para.push(lines[i]!); i++}
    out.push(...wrapSpans(inlineSpans(para.join(' '), style, style.text), w))
    if (i < lines.length && !LIST_RE.test(lines[i]!)) blank()
  }

  while (out.length && out[out.length - 1]!.plain === '') out.pop()
  return out
}
