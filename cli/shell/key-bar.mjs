import {Box, h, useTheme} from './ink.mjs'
import {Text} from './theme.mjs'

// Static centered Norton/MC-style compositor bar: fixed order and meaning on
// every screen, never competing with per-pane local footers.
const items = [
  ['ctrl+f1', 'Ctrl+F1', 'Left'],
  ['ctrl+f2', 'Ctrl+F2', 'Right'],
  ['ctrl+p', 'Ctrl+P', 'Other'],
  ['ctrl+o', 'Ctrl+O', 'Panels'],
  ['tab', 'Tab', 'Focus'],
  ['alt+t', 'Alt+T', 'Term'],
  ['alt+q', 'Alt+Q', 'Quit'],
]

// Paint and hit-test the exact same centered horizontal spans (1-based columns).
export function keyBarCells(columns) {
  const fitted = []
  let total = 0
  for (const [key, cap, label] of items) {
    const gap = fitted.length ? 2 : 0
    const width = cap.length + 1 + label.length + 1
    if (total + gap + width > columns) break
    fitted.push({key, cap, label, gap, width})
    total += gap + width
  }
  const leading = Math.max(0, Math.floor((columns - total) / 2))
  let col = leading + 1
  return fitted.map(({key, cap, label, gap, width}, index) => {
    const marginLeft = index === 0 ? leading : gap
    col += index === 0 ? 0 : gap
    const start = col
    const end = start + width - 1
    col = end + 1
    return {key, cap, label, marginLeft, start, end}
  })
}

export function KeyBar({cells}) {
  return h(Box, {height: 1, backgroundColor: useTheme().colors.canvas}, ...cells.map(({key, cap, label, marginLeft}) =>
    h(Box, {key, marginLeft},
      h(Text, {bold: true}, cap),
      h(Text, {tone: 'muted'}, ' ' + label + ' '))))
}
