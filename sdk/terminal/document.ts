import {wheelRows, type TerminalInputEvent} from './input.ts'

export function documentScrollTop(event: TerminalInputEvent, top: number, height: number, end: number): number {
  const visible = Math.min(top, end)
  if (event.type === 'mouse') {
    const rows = wheelRows(event.action)
    if (rows) return Math.max(0, Math.min(end, visible + rows))
  }
  if (event.type === 'key') {
    switch (event.key) {
      case 'up': return Math.max(0, visible - 1)
      case 'down': return Math.min(end, visible + 1)
      case 'pageup': case 'shift+pageup': return Math.max(0, visible - height)
      case 'pagedown': case 'shift+pagedown': return Math.min(end, visible + height)
      case 'home': case 'ctrl+home': return 0
      case 'end': case 'ctrl+end': return Infinity
    }
  }
  return top
}
