export const tableGap = '  '
export function tableWidth(widths: readonly number[]) {
  return widths.reduce((sum, width) => sum + width, 0) + Math.max(0, widths.length - 1) * tableGap.length
}
export function tableUnderline(widths: readonly number[]) {
  return '─'.repeat(tableWidth(widths))
}
