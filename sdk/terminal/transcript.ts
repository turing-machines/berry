import {colToIndex} from './text.ts'
import {wheelRows, type TerminalMouseAction} from './input.ts'

export type TranscriptRow<T = unknown, S = string> = Readonly<{styled: S; plain: string; joinBefore?: string; contentStart?: number; copyGap?: number; toggle?: T}>
export type SelectionBounds = Readonly<{startRow: number; startCol: number; endRow: number; endCol: number}>
export type TranscriptMouseResult<T = unknown> = Readonly<{copied?: string; toggled?: T; focusedFeed?: true}>

// Bottom-anchored scrollable transcript viewport with document-coordinate
// drag/word/line selection and click-to-toggle hit testing.
export class ScrollableTranscript<T = unknown> {
  #offset = 0
  #maxOffset = 0
  #pinnedTotal = 0
  #unread = 0
  #lastBodyRows = 1
  #lastSliceStart = 0
  #lastRows: readonly TranscriptRow<T, unknown>[] = []
  #selAnchor: {row: number; col: number} | null = null
  #selFocus: {row: number; col: number} | null = null
  #gesture: 'press' | 'drag' | null = null
  #lastClickAt = 0
  #lastClickRow = -1
  #lastClickCol = -1
  #clickCount = 0

  readonly #hitTest: ((row: number, column: number) => T | undefined) | undefined

  constructor(hitTest?: (row: number, column: number) => T | undefined) {this.#hitTest = hitTest}

  // Selection clamps to character boundaries; actions hit only actual viewport cells.
  #target(col: number, row: number): T | undefined {
    const index = this.#lastSliceStart + row - 1
    if (col < 1 || row < 1 || row > this.#lastBodyRows || index >= this.#lastRows.length) return
    return this.#hitTest?.(index, col - 1) ?? this.#lastRows[index]?.toggle
  }

  get offset(): number {return this.#offset}
  get top(): number {return this.#maxOffset - this.#offset}
  get unread(): number {return this.#unread}
  get bodyRows(): number {return this.#lastBodyRows}
  get hasSelection(): boolean {return this.selectionBounds() !== null}

  reset(): void {
    this.#offset = 0
    this.#maxOffset = 0
    this.#pinnedTotal = 0
    this.#unread = 0
    this.clearSelection()
  }

  scrollBy(delta: number): void {
    this.#offset = Math.max(0, Math.min(this.#maxOffset, this.#offset + delta))
    if (this.#offset === 0) this.#unread = 0
  }

  scrollToBottom(): void {
    this.#offset = 0
    this.#unread = 0
  }

  scrollToTop(): void {
    this.#offset = this.#maxOffset
  }

  // Adjust pinned row count when older history rows are prepended at the top
  // so bottom-anchored offset stays on the exact same line without false unread counts.
  notePrepended(delta: number): void {
    if (delta <= 0 || !this.#pinnedTotal) return
    this.#pinnedTotal += delta
    if (this.#selAnchor) this.#selAnchor = {row: this.#selAnchor.row + delta, col: this.#selAnchor.col}
    if (this.#selFocus) this.#selFocus = {row: this.#selFocus.row + delta, col: this.#selFocus.col}
  }

  clearSelection(): void {
    this.#selAnchor = null
    this.#selFocus = null
    this.#gesture = null
  }

  selectionBounds(): SelectionBounds | null {
    if (!this.#selAnchor || !this.#selFocus) return null
    const forward = this.#selAnchor.row < this.#selFocus.row
      || (this.#selAnchor.row === this.#selFocus.row && this.#selAnchor.col <= this.#selFocus.col)
    const a = forward ? this.#selAnchor : this.#selFocus
    const b = forward ? this.#selFocus : this.#selAnchor
    if (a.row === b.row && a.col === b.col) return null
    return {startRow: a.row, startCol: a.col, endRow: b.row, endCol: b.col}
  }

  selectedText(): string {
    const bounds = this.selectionBounds()
    if (!bounds) return ''
    let text = ''
    for (let r = bounds.startRow; r <= bounds.endRow && r < this.#lastRows.length; r++) {
      const row = this.#lastRows[r]!
      const ch = Array.from(row.plain)
      const c0 = Math.max(row.contentStart ?? 0, r === bounds.startRow ? bounds.startCol : 0)
      if (r !== bounds.startRow) text += row.joinBefore ?? '\n'
      const end = r === bounds.endRow ? bounds.endCol : ch.length
      if (row.copyGap !== undefined && row.copyGap >= c0 && row.copyGap < end) ch[row.copyGap] = ''
      text += ch.slice(c0, end).join('')
    }
    return text
  }

  place(all: readonly TranscriptRow<T, unknown>[], bodyRows: number, top?: number): void {
    if (top === undefined && this.#offset > 0 && this.#pinnedTotal > 0 && all.length > this.#pinnedTotal) {
      const delta = all.length - this.#pinnedTotal
      this.#offset += delta
      this.#unread += delta
    }
    this.#pinnedTotal = all.length
    this.#maxOffset = Math.max(0, all.length - bodyRows)
    this.#offset = Math.max(0, Math.min(this.#maxOffset, top === undefined ? this.#offset : this.#maxOffset - top))
    if (this.#offset === 0) this.#unread = 0
    this.#lastBodyRows = bodyRows
    this.#lastSliceStart = this.top
    this.#lastRows = all
  }

  styledRow<S>(row: TranscriptRow<T, S> | undefined, index: number, highlight: (plain: string, c0: number, c1: number) => S): S | string {
    if (!row) return ''
    const bounds = this.selectionBounds()
    if (!bounds || index < bounds.startRow || index > bounds.endRow) return row.styled
    const len = Array.from(row.plain).length
    const c0 = index === bounds.startRow ? Math.min(len, bounds.startCol) : 0
    const c1 = index === bounds.endRow ? Math.min(len, bounds.endCol) : len
    return c0 >= c1 ? row.styled : highlight(row.plain, c0, c1)
  }

  slice<S>(all: readonly TranscriptRow<T, S>[], bodyRows: number, highlight: (plain: string, c0: number, c1: number) => S, top?: number): (S | string)[] {
    this.place(all, bodyRows, top)
    return Array.from({length: bodyRows}, (_, i) => this.styledRow(all[this.top + i], this.top + i, highlight))
  }

  #clampPoint(screenRow: number, screenCol: number): {row: number; col: number} {
    const maxRow = Math.max(0, this.#lastRows.length - 1)
    const row = Math.max(0, Math.min(maxRow, this.#lastSliceStart + Math.max(0, Math.min(this.#lastBodyRows - 1, screenRow - 1))))
    const col = colToIndex(this.#lastRows[row]?.plain ?? '', Math.max(0, screenCol - 1))
    return {row, col}
  }

  #selectWordAt(pt: {row: number; col: number}): void {
    const ch = Array.from(this.#lastRows[pt.row]?.plain ?? '')
    if (!ch.length) return
    const idx = Math.min(pt.col, ch.length - 1)
    const isWord = (c: string) => /[\p{L}\p{N}_./-]/u.test(c)
    const target = isWord(ch[idx]!)
    let start = idx
    let end = idx + 1
    while (start > 0 && isWord(ch[start - 1]!) === target) start--
    while (end < ch.length && isWord(ch[end]!) === target) end++
    this.#selAnchor = {row: pt.row, col: start}
    this.#selFocus = {row: pt.row, col: end}
  }

  handleMouse(action: TerminalMouseAction, col: number, row: number): TranscriptMouseResult<T> {
    const rows = wheelRows(action)
    if (rows) {this.scrollBy(-rows); return this.#offset > 0 ? {focusedFeed: true} : {}}
    if (action === 'drag') {
      if (!this.#gesture) return {}
      this.#gesture = 'drag'
      if (row < 1) this.scrollBy(1)
      else if (row > this.#lastBodyRows) this.scrollBy(-1)
      this.#selFocus = this.#clampPoint(row, col)
      return {}
    }
    if (action === 'down') {
      if (row < 1 || row > this.#lastBodyRows || this.#lastSliceStart + row > this.#lastRows.length) {this.clearSelection(); return {}}
      const pt = this.#clampPoint(row, col)
      const now = Date.now()
      this.#clickCount = this.#target(col, row) === undefined && now - this.#lastClickAt <= 400
        && pt.row === this.#lastClickRow && Math.abs(pt.col - this.#lastClickCol) <= 2
        ? this.#clickCount + 1 : 1
      this.#lastClickAt = now
      this.#lastClickRow = pt.row
      this.#lastClickCol = pt.col
      if (this.#clickCount === 2) {
        this.#selectWordAt(pt)
        this.#gesture = null
        const text = this.selectedText()
        return text ? {focusedFeed: true, copied: text} : {focusedFeed: true}
      }
      if (this.#clickCount >= 3) {
        const len = Array.from(this.#lastRows[pt.row]?.plain ?? '').length
        this.#selAnchor = {row: pt.row, col: 0}
        this.#selFocus = {row: pt.row, col: len}
        this.#gesture = null
        const text = this.selectedText()
        return text ? {focusedFeed: true, copied: text} : {focusedFeed: true}
      }
      this.#selAnchor = pt
      this.#selFocus = pt
      this.#gesture = 'press'
      return {focusedFeed: true}
    }
    if (action === 'up' && this.#gesture) {
      const click = this.#gesture === 'press'
      this.#selFocus = this.#clampPoint(row, col)
      this.#gesture = null
      const text = this.selectedText()
      if (text) return {copied: text}
      const target = click && !this.hasSelection && this.#selAnchor ? this.#target(col, row) : undefined
      this.clearSelection()
      return target !== undefined ? {toggled: target} : {}
    }
    return {}
  }
}
