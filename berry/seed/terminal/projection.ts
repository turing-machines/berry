import headless from "@xterm/headless"
import { createRequire } from "node:module"

const { Terminal } = headless
// The addon's published typings import the browser DOM. This program consumes only its headless interface.
const { SerializeAddon } = createRequire(import.meta.url)("@xterm/addon-serialize") as {
  SerializeAddon: new () => headless.ITerminalAddon & { serialize(options: { scrollback: number }): string }
}

const KEYS: Readonly<Record<string, string>> = {
  Enter: "\r", Escape: "\x1b", Tab: "\t", Backspace: "\x7f", Delete: "\x1b[3~",
  Insert: "\x1b[2~", PageUp: "\x1b[5~", PageDown: "\x1b[6~",
  Up: "\x1b[A", Down: "\x1b[B", Right: "\x1b[C", Left: "\x1b[D", Home: "\x1b[H", End: "\x1b[F",
  F1: "\x1bOP", F2: "\x1bOQ", F3: "\x1bOR", F4: "\x1bOS", F5: "\x1b[15~", F6: "\x1b[17~",
  F7: "\x1b[18~", F8: "\x1b[19~", F9: "\x1b[20~", F10: "\x1b[21~", F11: "\x1b[23~", F12: "\x1b[24~",
}

/** One VT interpreter supplies observations and complete reconnect state. No ANSI-stripping surrogate. */
export class TerminalProjection {
  readonly terminal = new Terminal({ cols: 80, rows: 24, scrollback: 1000, allowProposedApi: true })
  readonly #serialize = new SerializeAddon()
  #cursor = true
  #pending = Promise.resolve()
  #bytes = 0

  constructor() {
    this.terminal.loadAddon(this.#serialize)
    this.terminal.parser.registerEscHandler({ final: "c" }, () => { this.#cursor = true; return false })
    for (const final of ["h", "l"]) this.terminal.parser.registerCsiHandler({ prefix: "?", final }, params => {
      if (params.includes(25)) this.#cursor = final === "h"
      return false
    })
  }

  get pendingBytes(): number { return this.#bytes }
  write(data: string): Promise<void> {
    const bytes = Buffer.byteLength(data)
    this.#bytes += bytes
    return this.#pending = this.#pending.then(() => new Promise<void>(resolve => this.terminal.write(data, () => {
      this.#bytes -= bytes
      resolve()
    })))
  }
  async flush(): Promise<void> { await this.#pending }
  replay(): string { return this.#serialize.serialize({ scrollback: 1000 }) }
  resize(cols: number, rows: number): Promise<void> {
    // Output already received was drawn at the old geometry; future PTY output follows this resize in the same queue.
    return this.#pending = this.#pending.then(() => { this.terminal.resize(cols, rows) })
  }
  keys(keys: readonly string[]): string {
    return keys.map(key => {
      if (/^Ctrl\+[a-z]$/i.test(key)) return String.fromCharCode(key.at(-1)!.toUpperCase().charCodeAt(0) - 64)
      const bytes = KEYS[key]
      if (bytes === undefined) throw new Error(`Unknown key ${key}; use Enter, Escape, Tab, Backspace, arrows, Home, End, PageUp, PageDown, Insert, Delete, F1..F12 or Ctrl+A..Z`)
      return this.terminal.modes.applicationCursorKeysMode && /^(Up|Down|Left|Right|Home|End)$/.test(key) ? bytes.replace("[", "O") : bytes
    }).join("")
  }
  snapshot(scrollback = 0) {
    const term = this.terminal, buffer = term.buffer.active
    const start = Math.max(0, buffer.baseY - scrollback)
    const cell = buffer.getNullCell()
    const counts = new Map<string, number>()
    const rows: { text: string; background: string }[][] = []
    for (let y = start; y < buffer.baseY + term.rows; y++) {
      const line = buffer.getLine(y), row: { text: string; background: string }[] = []
      for (let x = 0; line !== undefined && x < line.length; x++) {
        const value = line.getCell(x, cell)
        if (value === undefined || value.getWidth() === 0) continue
        const background = value.isInverse() ? `i:${value.getFgColorMode()}:${value.getFgColor()}` : `${value.getBgColorMode()}:${value.getBgColor()}`
        row.push({ text: value.getChars() || " ", background })
        if (y >= buffer.baseY) counts.set(background, (counts.get(background) ?? 0) + 1)
      }
      rows.push(row)
    }
    const dominant = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0]
    const lines = rows.map(row => {
      while (row.at(-1)?.text === " " && row.at(-1)?.background === dominant) row.pop()
      let line = "", marked = false
      for (const cell of row) {
        const highlight = cell.background !== dominant
        if (marked !== highlight) line += highlight ? "⟦" : "⟧"
        marked = highlight
        line += cell.text
      }
      return marked ? `${line}⟧` : line
    })
    return { cols: term.cols, rows: term.rows, alternate: buffer.type === "alternate", historyRows: buffer.baseY - start,
      cursor: this.#cursor ? { row: buffer.cursorY + 1, column: buffer.cursorX + 1 } : null, lines }
  }
  dispose(): void { this.terminal.dispose() }
}
