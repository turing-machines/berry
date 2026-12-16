import {TerminalBackground} from '../../adapters/terminal/background.ts'
import {sanitizeRow} from './text.ts'

export type TerminalOutput = Readonly<{
  columns?: number
  rows?: number
  write(chunk: string): unknown
  on?(event: 'resize', listener: () => void): unknown
  off?(event: 'resize', listener: () => void): unknown
}>

export type TerminalScreenOptions = Readonly<{mouse?: boolean; focus?: boolean; minCols?: number; minRows?: number}>

// Alternate-screen synchronized diff framebuffer. Enforces single-row
// containment, exact viewport height, leading EL2 clearing (preserving the
// rightmost column under ?7l), cursor placement, and OSC 52 copy.
export class TerminalScreen {
  readonly #output: TerminalOutput
  readonly #background = new TerminalBackground()
  readonly #mouse: boolean
  readonly #focus: boolean
  readonly #minCols: number
  readonly #minRows: number
  readonly #listeners = new Set<() => void>()
  readonly #onResize = () => {for (const fn of this.#listeners) fn()}
  #opened = false
  #lastCols = 0
  #lastRows = 0
  #lastRendered: string[] = []
  #lastCursor = ''

  constructor(output: TerminalOutput = process.stdout, options: TerminalScreenOptions = {}) {
    this.#output = output
    this.#mouse = options.mouse ?? true
    this.#focus = options.focus ?? true
    this.#minCols = options.minCols ?? 24
    this.#minRows = options.minRows ?? 8
  }

  get columns(): number {return Math.max(this.#minCols, this.#output.columns || 80)}
  get rows(): number {return Math.max(this.#minRows, this.#output.rows || 24)}

  open(): void {
    if (this.#opened) return
    this.#opened = true
    let init = '\x1b[?1049h\x1b[?7l\x1b[?25l\x1b[?2004h'
    if (this.#mouse) init += '\x1b[?1000h\x1b[?1002h\x1b[?1006h'
    if (this.#focus) init += '\x1b[?1004h'
    init += '\x1b[2J\x1b[H'
    this.#output.write(init)
    this.#output.on?.('resize', this.#onResize)
  }

  close(): void {
    if (!this.#opened) return
    this.#opened = false
    this.#output.off?.('resize', this.#onResize)
    let exit = this.#background.select()
    if (this.#mouse) exit += '\x1b[?1006l\x1b[?1002l\x1b[?1000l'
    if (this.#focus) exit += '\x1b[?1004l'
    exit += '\x1b[?2004l\x1b[?7h\x1b[?25h\x1b[?1049l'
    this.#output.write(exit)
  }

  onResize(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => {this.#listeners.delete(listener)}
  }

  invalidate(): void {
    this.#lastCols = 0
    this.#lastRows = 0
  }

  copy(text: string): boolean {
    if (!text) return false
    const encoded = Buffer.from(text, 'utf8').toString('base64')
    this.#output.write(`\x1b]52;c;${encoded}\x07`)
    return true
  }

  draw(lines: readonly string[], cursor?: Readonly<{row: number; col: number; visible?: boolean}>, background?: string): void {
    const cols = this.columns
    const rows = this.rows
    const frame = new Array<string>(rows)
    for (let i = 0; i < rows; i++) frame[i] = sanitizeRow(lines[i] ?? '', cols)
    const cursorRow = Math.max(1, Math.min(rows, cursor?.row ?? rows))
    const cursorCol = Math.max(1, Math.min(cols, cursor?.col ?? 1))
    const cursorState = `${cursorRow}:${cursorCol}:${!!cursor?.visible}`
    const resized = cols !== this.#lastCols || rows !== this.#lastRows
    let patch = ''
    if (resized) {
      patch = '\x1b[2J\x1b[H' + frame.map((line, i) => `\x1b[${i + 1};1H${line}`).join('')
    } else {
      for (let i = 0; i < rows; i++) {
        // Clear row with leading EL2 before painting so full-width rows retain
        // their rightmost column when autowrap (?7l) is disabled.
        if (frame[i] !== this.#lastRendered[i]) patch += `\x1b[${i + 1};1H\x1b[0m\x1b[2K${frame[i]}`
      }
    }
    const color = this.#background.select(background)
    if (!color && !patch && cursorState === this.#lastCursor) return
    this.#lastCols = cols
    this.#lastRows = rows
    this.#lastRendered = frame
    this.#lastCursor = cursorState
    this.#output.write(`\x1b[?2026h\x1b[?25l${color}${patch}\x1b[${cursorRow};${cursorCol}H${cursor?.visible ? '\x1b[?25h' : ''}\x1b[?2026l`)
  }
}
