import {stripVTControlCharacters} from 'node:util'

export const ANSI_RESET = '\x1b[0m'

const SGR_RE = /\x1b\[[0-9;]*m/y
const CSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]/y
const OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/y

export function charWidth(cp: number): number {
  if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) return 0
  if ((cp >= 0x0300 && cp <= 0x036f) || (cp >= 0x1ab0 && cp <= 0x1aff) || (cp >= 0x1dc0 && cp <= 0x1dff)
    || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2060 && cp <= 0x206f)
    || (cp >= 0x20d0 && cp <= 0x20ff) || (cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0xfe20 && cp <= 0xfe2f)) return 0
  if (cp >= 0x1100 && (cp <= 0x115f || cp === 0x2329 || cp === 0x232a
    || (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) || (cp >= 0xac00 && cp <= 0xd7a3)
    || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe10 && cp <= 0xfe19) || (cp >= 0xfe30 && cp <= 0xfe6f)
    || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) || cp >= 0x1f300)) return 2
  return 1
}

export function displayWidth(text: string): number {
  let width = 0
  for (const ch of text) width += charWidth(ch.codePointAt(0)!)
  return width
}

export function padRight(width: number, target: number): string {
  return ' '.repeat(Math.max(0, target - width))
}

// Strip VT escapes, normalize line endings, expand tabs, and drop all C0/C1
// control bytes other than LF so multiline text can never affect terminal state.
export function sanitizeMultiline(text: unknown): string {
  return stripVTControlCharacters(String(text ?? ''))
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, '  ')
    .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, '')
}

// Single-line domain: guaranteed free of CR, LF, TAB, ESC, and C0/C1 controls.
export function sanitizeLine(text: unknown): string {
  return sanitizeMultiline(text).replace(/\n+/g, ' ')
}

export function clipPlain(text: unknown, maxCols: number): string {
  const safe = sanitizeLine(text)
  let out = ''
  let width = 0
  for (const ch of safe) {
    const w = charWidth(ch.codePointAt(0)!)
    if (width + w > maxCols) break
    out += ch
    width += w
  }
  return out
}

export function wrapPlain(text: unknown, width: number): string[] {
  const limit = Math.max(1, width)
  const out: string[] = []
  for (const raw of sanitizeMultiline(text).split('\n')) {
    if (!raw) {out.push(''); continue}
    let line = ''
    let cols = 0
    for (const ch of raw) {
      const w = charWidth(ch.codePointAt(0)!)
      if (cols > 0 && cols + w > limit) {
        out.push(line)
        line = ''
        cols = 0
      }
      if (w <= limit) {
        line += ch
        cols += w
      }
    }
    out.push(line)
  }
  return out
}

// Framebuffer row invariant: allow only SGR color/attribute sequences and
// printable characters within `maxCols` display columns so no row can wrap,
// move the cursor onto an adjacent row, or desynchronize a row-diff cache.
export function sanitizeRow(line: unknown, maxCols: number): string {
  const src = String(line ?? '')
  let out = ''
  let width = 0
  let i = 0
  let styled = false
  let clipped = false
  while (i < src.length) {
    if (src[i] === '\x1b') {
      SGR_RE.lastIndex = i
      const sgr = SGR_RE.exec(src)
      if (sgr) {
        out += sgr[0]
        styled = sgr[0] !== ANSI_RESET && sgr[0] !== '\x1b[m'
        i = SGR_RE.lastIndex
        continue
      }
      CSI_RE.lastIndex = i
      OSC_RE.lastIndex = i
      const skip = CSI_RE.exec(src) || OSC_RE.exec(src)
      i += skip ? skip[0].length : (i + 1 < src.length && src.charCodeAt(i + 1) >= 0x20 && src.charCodeAt(i + 1) <= 0x7e ? 2 : 1)
      continue
    }
    const cp = src.codePointAt(i)!
    const ch = String.fromCodePoint(cp)
    i += ch.length
    if (cp === 0x09 || cp === 0x0a || cp === 0x0d) {
      if (width + 1 > maxCols) {clipped = true; break}
      out += ' '
      width += 1
      continue
    }
    if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) continue
    const w = charWidth(cp)
    if (width + w > maxCols) {clipped = true; break}
    out += ch
    width += w
  }
  return (styled || clipped) ? out + ANSI_RESET : out
}

export function colToIndex(plain: string, targetCol: number): number {
  let col = 0
  let idx = 0
  for (const ch of plain) {
    const w = charWidth(ch.codePointAt(0)!)
    if (col + w > targetCol) return idx
    col += w
    idx++
  }
  return idx
}
