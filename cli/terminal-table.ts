import type {InspectColor} from 'node:util'
import {clipTerminalLine, terminalLine, terminalValue, terminalWidth} from './terminal-rows.ts'
import {tableGap as gap, tableUnderline, tableWidth} from '../sdk/node/index.ts'

type Cell = string | Readonly<{text: string; style: InspectColor}>
const display = (cell: Cell) => typeof cell === 'string' ? terminalLine(cell) : terminalValue(cell.text, cell.style)

// Width is measured in terminal cells. Only the renderer can add ANSI styling.
function aligned(cells: readonly string[], widths: readonly number[], rightFrom: number, sizes?: readonly number[]) {
  return cells.map((text, i) => {
    const width = widths[i] ?? 0
    const pad = width ? ' '.repeat(Math.max(0, width - (sizes?.[i] ?? terminalWidth(text)))) : ''
    return i >= rightFrom ? pad + text : text + pad
  }).join(gap).trimEnd()
}

export function tableRow(cells: readonly Cell[], widths: readonly number[], rightFrom = cells.length) {
  return aligned(cells.map(display), widths, rightFrom)
}

export class TerminalTable {
  readonly #stacked: readonly string[]
  readonly #widths: readonly number[]
  readonly #rightFrom: number
  readonly #width: number
  readonly #header: string
  #headerVisible = false

  constructor(headings: readonly string[], minimumWidths: readonly number[], rightFrom = headings.length) {
    const labels = headings.map(terminalLine)
    const sizes = labels.map(terminalWidth)
    const longest = Math.max(...sizes)
    this.#stacked = labels.map((label, i) => label + ' '.repeat(longest - sizes[i]!) + gap)
    this.#widths = sizes.map((width, i) => Math.max(width, minimumWidths[i] ?? 0))
    this.#rightFrom = rightFrom
    this.#width = tableWidth(this.#widths)
    this.#header = aligned(labels, this.#widths, rightFrom, sizes) + '\n' + tableUnderline(this.#widths)
  }

  static format(headings: readonly string[], rows: readonly (readonly string[])[], layout?: {flex: number; optional: readonly number[]; fill?: boolean}, columns = process.stdout.columns || Infinity) {
    const values = rows.map(row => row.map(terminalLine))
    const widths = headings.map(terminalWidth)
    const sizes: number[][] = []
    for (const row of values) {
      const measured = row.map(terminalWidth)
      sizes.push(measured)
      for (let i = 0; i < widths.length; i++) widths[i] = Math.max(widths[i]!, measured[i]!)
      // Column maxima only grow. Once the table stacks, later rows need no widths.
      if (!layout && Number.isFinite(columns) && tableWidth(widths) >= columns) break
    }
    if (layout && Number.isFinite(columns) && (layout.fill || tableWidth(widths) >= columns)) {
      const keep = headings.map((_, i) => i)
      const flex = layout.flex
      const fixed = () => tableWidth(keep.map(i => i === flex ? 0 : widths[i]!))
      const minimum = Math.min(widths[flex]!, Math.max(12, terminalWidth(headings[flex]!)))
      for (const i of layout.optional) {
        if (fixed() + minimum < columns) break
        keep.splice(keep.indexOf(i), 1)
      }
      const available = columns - 1 - fixed()
      widths[flex] = Math.max(terminalWidth(headings[flex]!), layout.fill ? available : Math.min(widths[flex]!, available))
      const table = new TerminalTable(keep.map(i => headings[i]!), keep.map(i => widths[i]!))
      return values.length ? values.map(row => table.#row(keep.map(i => i === flex ? clipTerminalLine(row[i]!, widths[i]!, '…') : row[i]!), columns)).join('\n') : table.#header
    }
    const table = new TerminalTable(headings, widths)
    return values.length ? values.map((row, i) => table.#row(row, columns, sizes[i])).join('\n') : table.#header
  }

  row(cells: readonly Cell[], columns = process.stdout.columns || Infinity) {
    return this.#row(cells.map(display), columns)
  }

  #row(cells: readonly string[], columns: number, measured?: readonly number[]) {
    if (this.#width < columns) {
      const sizes = measured ?? cells.map(terminalWidth)
      if (sizes.every((width, i) => width <= this.#widths[i]!)) {
        const header = this.#headerVisible ? '' : this.#header + '\n'
        this.#headerVisible = true
        return header + aligned(cells, this.#widths, this.#rightFrom, sizes)
      }
    }
    // Stacked rows keep every label and value. A wider terminal restores the
    // header before the next row, without rewriting previous results.
    this.#headerVisible = false
    return this.#stacked.map((prefix, i) => (prefix + cells[i]!).trimEnd()).join('\n')
  }
}
