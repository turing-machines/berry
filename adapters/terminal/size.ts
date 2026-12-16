import {Refusal} from '../refusal.ts'

export const terminalBounds = Object.freeze({minCols: 20, maxCols: 240, minRows: 5, maxRows: 160})

// Viewers report their physical size. The Computer owns the bounded PTY grid.
export function terminalSize(cols: number, rows: number) {
  if (!Number.isSafeInteger(cols) || !Number.isSafeInteger(rows) || cols < 1 || rows < 1)
    throw new Refusal('Terminal dimensions must be positive integers')
  return {
    cols: Math.min(terminalBounds.maxCols, Math.max(terminalBounds.minCols, cols)),
    rows: Math.min(terminalBounds.maxRows, Math.max(terminalBounds.minRows, rows)),
  }
}
