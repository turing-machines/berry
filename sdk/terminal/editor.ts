import {charWidth, colToIndex} from './text.ts'
import type {TerminalKey} from './input.ts'

type EditorState = Readonly<{draft: string; cursor: number; history: readonly string[]; historyIndex: number; savedDraft: string}>

export type ComposerLayout = Readonly<{visible: readonly string[]; continued: readonly boolean[]; cursorRow: number; cursorCol: number; inner: number}>

// Codepoint-safe multiline terminal line editor with display-width wrapping
// and bounded prompt history.
export class LineEditor {
  readonly #history: string[] = []
  readonly #maxHistory: number
  #draft = ''
  #cursor = 0
  #historyIndex = -1
  #savedDraft = ''

  constructor(maxHistory = 100, state?: EditorState) {
    this.#maxHistory = maxHistory
    if (state) {
      this.set(state.draft, state.cursor)
      this.#history.push(...state.history.slice(-maxHistory))
      this.#historyIndex = Math.min(state.historyIndex, this.#history.length - 1)
      this.#savedDraft = state.savedDraft
    }
  }

  snapshot(): EditorState {
    return {draft: this.#draft, cursor: this.#cursor, history: this.#history.slice(),
      historyIndex: this.#historyIndex, savedDraft: this.#savedDraft}
  }

  get draft(): string {return this.#draft}
  get cursor(): number {return this.#cursor}
  get empty(): boolean {return this.#draft.length === 0}
  get browsingHistory(): boolean {return this.#historyIndex !== -1}

  set(text: string, cursor?: number): void {
    this.#draft = text
    const length = Array.from(text).length
    this.#cursor = cursor === undefined ? length : Math.max(0, Math.min(cursor, length))
  }

  clear(): void {
    this.#draft = ''
    this.#cursor = 0
    this.#historyIndex = -1
    this.#savedDraft = ''
  }

  insert(text: string): void {
    const chars = Array.from(this.#draft)
    this.#draft = chars.slice(0, this.#cursor).join('') + text + chars.slice(this.#cursor).join('')
    this.#cursor += Array.from(text).length
  }

  backspace(): void {
    if (this.#cursor <= 0) return
    const chars = Array.from(this.#draft)
    chars.splice(this.#cursor - 1, 1)
    this.#draft = chars.join('')
    this.#cursor--
  }

  deleteForward(): void {
    const chars = Array.from(this.#draft)
    if (this.#cursor >= chars.length) return
    chars.splice(this.#cursor, 1)
    this.#draft = chars.join('')
  }

  moveLeft(): void {this.#cursor = Math.max(0, this.#cursor - 1)}
  moveRight(): void {this.#cursor = Math.min(Array.from(this.#draft).length, this.#cursor + 1)}
  home(): void {this.#cursor = 0}
  end(): void {this.#cursor = Array.from(this.#draft).length}

  edit(key: TerminalKey): void {
    switch (key) {
      case 'backspace': return this.backspace()
      case 'delete': return this.deleteForward()
      case 'left': return this.moveLeft()
      case 'right': return this.moveRight()
      case 'ctrl+a': case 'home': return this.home()
      case 'ctrl+e': case 'end': return this.end()
      case 'ctrl+k': return this.killToEnd()
      case 'ctrl+u': return this.killToStart()
      case 'ctrl+w': return this.killWord()
      case 'newline': return this.insert('\n')
    }
  }

  killToStart(): void {
    const chars = Array.from(this.#draft)
    this.#draft = chars.slice(this.#cursor).join('')
    this.#cursor = 0
  }

  killToEnd(): void {
    this.#draft = Array.from(this.#draft).slice(0, this.#cursor).join('')
  }

  killWord(): void {
    const chars = Array.from(this.#draft)
    let start = this.#cursor
    while (start > 0 && /\s/.test(chars[start - 1]!)) start--
    while (start > 0 && !/\s/.test(chars[start - 1]!)) start--
    chars.splice(start, this.#cursor - start)
    this.#draft = chars.join('')
    this.#cursor = start
  }

  clickCol(displayCol: number): void {
    if (!this.#draft.includes('\n')) this.#cursor = colToIndex(this.#draft, Math.max(0, displayCol))
  }

  historyPrev(): boolean {
    if (this.#draft.includes('\n') || !this.#history.length) return false
    if (this.#historyIndex === -1) {
      this.#savedDraft = this.#draft
      this.#historyIndex = this.#history.length - 1
    } else if (this.#historyIndex > 0) this.#historyIndex--
    this.set(this.#history[this.#historyIndex]!)
    return true
  }

  historyNext(): boolean {
    if (this.#historyIndex === -1) return false
    if (this.#historyIndex < this.#history.length - 1) {
      this.#historyIndex++
      this.set(this.#history[this.#historyIndex]!)
    } else {
      this.#historyIndex = -1
      this.set(this.#savedDraft)
    }
    return true
  }

  submit(recordHistory = true): string {
    const text = this.#draft.trim()
    this.clear()
    if (text && recordHistory) {
      this.#history.push(text)
      if (this.#history.length > this.#maxHistory) this.#history.shift()
    }
    return text
  }

  layout(width: number, maxVisible: number): ComposerLayout {
    const inner = Math.max(4, width - 3)
    const chars = Array.from(this.#draft)
    const lines: string[] = []
    const continued: boolean[] = []
    let lineStart = 0
    let cursorRow = 0
    let cursorCol = 0
    const flush = (segment: readonly string[], startIdx: number, endIdx: number) => {
      if (!segment.length) {
        if (this.#cursor >= startIdx && this.#cursor <= endIdx) {cursorRow = lines.length; cursorCol = 0}
        continued.push(false)
        lines.push('')
        return
      }
      let pos = 0
      while (pos < segment.length) {
        let end = pos
        let w = 0
        while (end < segment.length) {
          const cw = charWidth(segment[end]!.codePointAt(0)!)
          if (end > pos && w + cw > inner) break
          w += cw
          end++
        }
        const segStart = startIdx + pos
        const segEnd = startIdx + end
        if (this.#cursor >= segStart && this.#cursor <= segEnd) {cursorRow = lines.length; cursorCol = this.#cursor - segStart}
        continued.push(pos > 0)
        lines.push(segment.slice(pos, end).join(''))
        pos = end
      }
    }
    for (let i = 0; i <= chars.length; i++) {
      if (i === chars.length || chars[i] === '\n') {
        flush(chars.slice(lineStart, i), lineStart, i)
        lineStart = i + 1
      }
    }
    const limit = Math.max(1, maxVisible)
    const scrollTop = Math.max(0, cursorRow - limit + 1)
    const visible = lines.slice(scrollTop, scrollTop + limit)
    return {visible, continued: continued.slice(scrollTop, scrollTop + limit), cursorRow: cursorRow - scrollTop, cursorCol, inner}
  }
}
