import type {ProcessObservation} from '../adapters/process/contract.ts'
import {TerminalBackground} from '../adapters/terminal/background.ts'
import {monochrome} from './terminal-rows.ts'
import type {TerminalViewport} from './terminal-workspace.ts'

type Screen = NonNullable<ProcessObservation['screen']>
const alternate = '\x1b[?1049h'
const leaveAlternate = '\x1b[?1049l'
const syncStart = '\x1b[?2026h'
const syncEnd = '\x1b[?2026l'
const hideCursor = '\x1b[?25l'
const showCursor = '\x1b[?25h'
const disableAutowrap = '\x1b[?7l'
const enableAutowrap = '\x1b[?7h'
const disableMode = (mode: string) => mode.replace(/[hl]$/, flag => flag === 'h' ? 'l' : 'h')

// Paint only the application's part of the primary screen. A fullscreen
// process selects the alternate buffer itself. The authoritative VT supplies
// self-contained rows, so reconnect never replays device queries or keystrokes
// and updates diff individual lines without full-screen clears or cursor jumps.
export class TerminalDisplay {
  readonly #output: NodeJS.WriteStream
  readonly #color: boolean
  readonly #pane: TerminalViewport | undefined
  readonly #background = new TerminalBackground()
  #primary = ''
  #row = 0
  #alternate = false
  #altCols = 0
  #altRows: string[] = []
  #modes = new Set<string>()
  #clipboardSeq = 0
  #lastAnsi = ''
  constructor(output: NodeJS.WriteStream, color: boolean, pane?: TerminalViewport) {
    this.#output = output
    this.#color = color
    this.#pane = pane
  }

  mode(number: number) {return this.#modes.has('\x1b[?' + number + 'h')}

  draw(screen: Screen) {
    const newClipboard = screen.clipboard && screen.clipboard.seq > this.#clipboardSeq ? screen.clipboard : undefined
    const sameAnsi = screen.ansi === this.#lastAnsi
    const split = screen.ansi.indexOf(alternate)
    if (newClipboard) this.#clipboardSeq = newClipboard.seq
    const clipboardSeq = newClipboard ? `\x1b]52;c;${newClipboard.data}\x07` : ''
    const controls = this.#pane ? '' : this.#background.select(this.#color && split >= 0 ? screen.background : undefined) + clipboardSeq
    if (newClipboard && this.#pane) this.#pane.copy(Buffer.from(newClipboard.data, 'base64').toString('utf8'))
    if (sameAnsi) {
      if (controls) this.#output.write(controls)
      return
    }

    this.#lastAnsi = screen.ansi
    const rawModes = screen.ansi.match(/(?:\x1b\[\??\d+[hl])+$/)?.[0] ?? ''
    const cells = screen.ansi.slice(0, screen.ansi.length - rawModes.length)
    const tokens: string[] = rawModes.match(/\x1b\[\??\d+[hl]/g) ?? []
    const cursorHidden = tokens.includes(hideCursor)
    const nextModes = new Set(tokens.filter(token => token !== hideCursor))
    // A snapshot also serializes the live pen after the last cell. In a
    // fullscreen app that pen belongs to the alternate buffer. Only paint
    // instructions that affect the shell's visible cells belong here.
    const primary = (split < 0 ? cells : cells.slice(0, split)).replace(/(?:\x1b\[[\d;]*m)+$/, '')
    const alt = split < 0 ? '' : cells.slice(split + alternate.length)
    const rows = alt.startsWith('\x1b[H') ? alt.slice(3).replace(/\x1b\[\d+;\d+H$/, '').split('\r\n') : undefined
    if (this.#pane) {
      this.#modes = nextModes
      this.#pane.draw(rows ?? screen.lines, {row: screen.y + 1, col: screen.x + 1, visible: !cursorHidden})
      return
    }

    let out = syncStart
    for (const mode of this.#modes) if (!nextModes.has(mode)) out += disableMode(mode)
    if (this.#alternate && (split < 0 || primary !== this.#primary)) {
      out += enableAutowrap + leaveAlternate
      this.#alternate = false
      this.#altRows = []
    }
    if (primary !== this.#primary) {
      out += hideCursor
      if (primary.startsWith(this.#primary)) out += primary.slice(this.#primary.length)
      else out += (this.#row ? '\x1b[' + this.#row + 'A' : '') + '\r\x1b[0m\x1b[J' + primary
      this.#primary = primary
    }
    if (split < 0) {
      this.#row = screen.y
    } else {
      const entered = !this.#alternate
      if (entered) {
        // Hide cursor AFTER switching to the alternate screen: Windows Terminal
        // and ConPTY track cursor visibility per screen buffer.
        out += alternate + hideCursor + disableAutowrap
        this.#alternate = true
      } else {
        out += hideCursor
      }
      if (rows && rows.length === screen.rows) {
        const resized = entered || screen.cols !== this.#altCols || rows.length !== this.#altRows.length
        if (resized) {
          out += '\x1b[H\x1b[0m\x1b[2J'
          for (let i = 0; i < rows.length; i++) if (rows[i]) out += `\x1b[${i + 1};1H${rows[i]}`
        } else {
          for (let i = 0; i < rows.length; i++) {
            // Erase the row BEFORE painting: with autowrap disabled (?7l), a
            // trailing \x1b[K erases the final column of any full-width row.
            if (rows[i] !== this.#altRows[i]) out += `\x1b[${i + 1};1H\x1b[0m\x1b[2K${rows[i]}\x1b[0m`
          }
        }
        out += `\x1b[${screen.y + 1};${screen.x + 1}H`
        this.#altCols = screen.cols
        this.#altRows = rows
      } else {
        out += '\x1b[H\x1b[0m\x1b[2J' + alt
        this.#altRows = []
      }
    }
    for (const mode of nextModes) if (!this.#modes.has(mode)) out += mode
    this.#modes = nextModes
    out += cursorHidden ? hideCursor : showCursor
    out += controls + syncEnd
    this.#output.write(this.#color ? out : monochrome(out))
  }

  close() {
    if (this.#pane) return
    let out = this.#background.select()
    for (const mode of this.#modes) out += disableMode(mode)
    this.#modes.clear()
    if (this.#alternate) {
      out += enableAutowrap + leaveAlternate
      this.#alternate = false
      this.#altRows = []
    }
    out += '\x1b[0m' + showCursor
    this.#output.write(out)
  }
}
