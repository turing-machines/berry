import {stripVTControlCharacters, styleText, type InspectColor} from 'node:util'
import stringWidth from 'string-width'

export const terminalLine = (value: string) => stripVTControlCharacters(value).replace(/[\x00-\x1f\x7f-\x9f]/gu, ' ')
export const terminalColorEnabled = () => !process.env.NO_COLOR && process.env.TERM !== 'dumb'

// Preserve non-color attributes such as inverse selection and concealed text.
// The VT serializes palette and RGB colors as groups of SGR parameters.
export function monochrome(text: string) {
  return text.replace(/\x1b\[([\d;]+)m/g, (_, parameters: string) => {
    const codes = parameters.split(';').map(Number)
    const attributes = []
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i]!
      if (code === 38 || code === 48 || code === 58) i += codes[i + 1] === 2 ? 4 : 2
      else if ((code < 30 || code > 49) && (code < 90 || code > 107) && code !== 59) attributes.push(code)
    }
    return attributes.length ? '\x1b[' + attributes.join(';') + 'm' : ''
  })
}

// Each printable ASCII code unit occupies one terminal cell.
export function terminalWidth(text: string) {
  return /[^\x20-\x7e]/u.test(text) ? stringWidth(text) : text.length
}
// Sanitize external text before adding our own styles. Redirected output stays plain.
export function terminalValue(value: string, style: InspectColor, stream = process.stdout as NodeJS.WriteStream) {
  const text = terminalLine(value)
  return stream.isTTY && terminalColorEnabled() ? styleText(style, text, {stream}) : text
}
let graphemes: Intl.Segmenter | undefined
function segments(text: string) {
  graphemes ??= new Intl.Segmenter()
  return graphemes.segment(text)
}

export function clipTerminalLine(text: string, limit: number, suffix = '') {
  if (terminalWidth(text) <= limit) return text
  let line = '', width = terminalWidth(suffix)
  for (const {segment} of segments(text)) {
    width += terminalWidth(segment)
    if (width > limit) break
    line += segment
  }
  return line + suffix
}

// Only these rows belong to the live view. Permanent results above them
// stay in scrollback. Bound each row to one line, including wide glyphs.
export class TerminalRows {
  readonly #screen: Pick<NodeJS.WriteStream, 'rows' | 'columns' | 'write'>
  #visible: string[] = []
  #columns = 0
  constructor(screen: Pick<NodeJS.WriteStream, 'rows' | 'columns' | 'write'>) {this.#screen = screen}
  draw(rows: readonly string[], decorate?: (line: string, index: number) => string) {
    const columns = this.#screen.columns || 80
    const start = Math.max(0, rows.length - Math.max(1, (this.#screen.rows || 24) - 1))
    const visible = rows.slice(start).map(row => {
      const text = terminalLine(row)
      return clipTerminalLine(text, columns - 1)
    })
    // A narrower window can reflow earlier live lines onto extra physical
    // rows. Remove those too before appending the next permanent result.
    let count = this.#visible.length
    if (columns < this.#columns) for (const line of this.#visible) {
      let used = 0
      for (const {segment} of segments(stripVTControlCharacters(line))) {
        const width = terminalWidth(segment)
        if (used && used + width > columns) {count++; used = 0}
        used += width
      }
    }
    const erase = count ? '\x1b[' + count + 'A\r\x1b[J' : ''
    const painted = decorate ? visible.map((line, i) => decorate(line, start + i)) : visible
    if (erase || visible.length) this.#screen.write(erase + (visible.length ? painted.join('\n') + '\n' : ''))
    this.#visible = painted
    this.#columns = columns
  }
}
