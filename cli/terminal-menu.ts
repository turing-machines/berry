import {EventEmitter, on} from 'node:events'
import {ANSI_RESET, menuRowRole, MenuSelection, sanitizeLine, systemTheme, TerminalInput, TerminalScreen, type TerminalInputEvent} from '../sdk/node/index.ts'
import {clipTerminalLine, terminalWidth, TerminalRows} from './terminal-rows.ts'

type Action = (signal: AbortSignal) => void | MenuPage | Promise<void | MenuPage>
export type MenuItem = Readonly<{id: string; label: string; detail?: string; line?(width: number): string; initial?: boolean; current?: boolean; options?: MenuPage} & ({page: MenuPage} | {action: Action})>
type Batch = Readonly<{marked: Set<string>; remove(ids: readonly string[]): MenuPage}>
export type MenuScreen = Readonly<{title: string; items: readonly MenuItem[]; notice?: string; next?: () => Promise<MenuScreen>; table?: (columns: number) => string[]; batch?: Batch}>
export type MenuPage = (signal: AbortSignal) => MenuScreen | Promise<MenuScreen>
export type MenuView = Readonly<{
  columns: number
  rows: number
  onResize(draw: () => void): () => void
  draw(rows: readonly string[]): void
  listen(accept: (event: TerminalInputEvent) => void): () => void
}>
type Frame = {page: MenuPage; focus?: string; query?: string; first?: string | undefined; options?: boolean}

// Keep the filter and stable item ID across visits. Re-read the page data on return.
export async function terminalMenu(root: MenuPage, signal: AbortSignal, view?: MenuView, fullscreen = false): Promise<void> {
  const path: Frame[] = [{page: root}]
  for (;;) {
    const action = await navigate(path, signal, view, fullscreen)
    signal.throwIfAborted()
    const next = await action(signal)
    if (next) path.push({page: next})
    else if (!fullscreen) return
    else if (path.at(-1)?.options) path.pop()
  }
}

// One input stream spans page transitions, including asynchronous loads.
// Release it before running an action so credential prompts own their cursor.
async function navigate(path: Frame[], signal: AbortSignal, view: MenuView | undefined, fullscreen: boolean): Promise<Action> {
  signal.throwIfAborted()
  const screen = view ? process.stdout : process.stderr
  const terminal = fullscreen && !view ? new TerminalScreen(screen) : undefined
  const panel = view ?? terminal
  const display = panel ? undefined : new TerminalRows(screen)
  const cancelled = new AbortController()
  signal = AbortSignal.any([signal, cancelled.signal])
  const events = new EventEmitter()
  const accept = (event: TerminalInputEvent) => {
    if (event.type === 'eof') events.emit('end')
    else if (event.type === 'key' && (event.key === 'ctrl+c' || event.key === 'ctrl+d' || event.key === 'escape' && !(fullscreen && path.length > 1)))
      cancelled.abort(new DOMException('Selection cancelled', 'AbortError'))
    else if (event.type === 'key' || event.type === 'text' || event.type === 'mouse') events.emit('key', event)
  }
  const keys = on(events, 'key', {signal, close: ['end']})
  const release = view ? view.listen(accept) : listen(accept)
  try {
    terminal?.open()
    for (;;) {
      const frame = path.at(-1)!
      let page = await frame.page(signal)
      signal.throwIfAborted()
      const selection = (query: string, id?: string) => {
        if (new Set(page.items.map(item => item.id)).size !== page.items.length) throw new Error('Duplicate menu item ID: ' + page.title)
        const focus = page.items.find(item => item.id === id)
        return new MenuSelection(page.items, query, focus, page.items.find(item => item.id === frame.first))
      }
      let menu = selection(frame.query ?? '', frame.focus)
      const back = path.length > 1
      let visible: readonly MenuItem[] = [], firstRow = 0, tableWidth = -1
      let headings: string[] = [], data = new Map<string, string>()
      const draw = () => {
        const {title, items, notice, batch} = page
        const heading = sanitizeLine(title) + (batch?.marked.size ? ' · ' + batch.marked.size + ' marked' : '') + (menu.query ? ' · ' + menu.query : '')
        function paint(line: string, item: MenuItem, width: number) {
          const cursor = item === menu.selected
          const role = menuRowRole(cursor, item.current, batch?.marked.has(item.id))
          if (!role) return line
          const padded = line + ' '.repeat(Math.max(0, width - terminalWidth(line)))
          const color = !process.env.NO_COLOR && process.env.TERM !== 'dumb'
          const style = color ? systemTheme.menu[role].ansi : role === 'chosen' ? '\x1b[1;4m' : '\x1b[7m'
          if (color && cursor && role === 'chosen') return systemTheme.menu.cursor.ansi + padded.slice(0, 2) + style + padded.slice(2) + ANSI_RESET
          return style + padded + ANSI_RESET
        }
        const prefix = (item: MenuItem) => item === menu.selected ? '› ' : '  '
        if (panel) {
          const width = panel.columns
          const gutter = '  '
          if (width !== tableWidth) {
            const lines = page.table?.(width - gutter.length) ?? []
            headings = lines.slice(0, 2)
            data = new Map(items.map((item, i) => [item.id, lines[i + 2] ?? item.line?.(width - gutter.length) ?? sanitizeLine(item.label)]))
            tableWidth = width
          }
          const rows = ['\x1b[1m' + heading + ANSI_RESET, ...headings.map(line => gutter + line)]
          firstRow = rows.length + 1
          visible = menu.visible(Math.max(1, panel.rows - rows.length - 1))
          frame.first = visible[0]?.id
          for (const item of visible) {
            const line = clipTerminalLine(prefix(item) + data.get(item.id), width)
            rows.push(paint(line, item, width))
          }
          if (!visible.length) rows.push(menu.query ? 'No matches' : 'No choices available')
          while (rows.length < panel.rows - 1) rows.push('')
          rows.push(notice ?? (back ? 'Enter select  ·  ← back' : 'Esc close'))
          panel.draw(rows)
          return
        }
        const size = Math.min(items.length, 8, Math.max(1, (screen.rows || 24) - (notice ? 3 : 2)))
        visible = menu.visible(size)
        const rows = visible.map(item => {
          if (item.line) return prefix(item) + item.line((screen.columns || 80) - 2)
          const detail = sanitizeLine(item.detail ?? '')
          const available = screen.columns - terminalWidth(prefix(item) + detail)
          const label = available > 0 ? clipTerminalLine(sanitizeLine(item.label), available, '…') : item.label
          return prefix(item) + label + detail
        })
        const hint = items.length ? 'type to filter, ↑ ↓ move, →/Enter select' : 'Esc cancel'
        if (!rows.length) rows.push(menu.query ? 'No matches' : 'No choices available')
        const shortcuts = hint + (back ? ', ← back' : '')
        display!.draw([heading + '  (' + shortcuts + ')', ...rows, ...(notice ? [notice] : [])], (line, index) =>
          visible[index - 1] ? paint(line, visible[index - 1]!, screen.columns - 1) : line)
      }
      const unwatch = panel ? panel.onResize(draw) : () => screen.off('resize', draw)
      if (!panel) screen.on('resize', draw)
      try {
        draw()
        let keypress = keys.next()
        let ready = page.next?.()
        for (;;) {
          const event = await (ready ? Promise.race([keypress, ready]) : keypress)
          signal.throwIfAborted()
          if ('items' in event) {
            page = event
            tableWidth = -1
            menu = selection(menu.query, menu.selected?.id)
            ready = page.next?.()
            draw()
            continue
          }
          if (event.done) throw new Error('Input closed')
          const press: TerminalInputEvent = event.value[0]
          const key = press.type === 'key' ? press.key : undefined
          if ((key === 'left' || key === 'escape') && back) {path.pop(); break}
          const item = menu.selected
          const batch = page.batch
          if (batch && (key === 'insert' || press.type === 'text' && press.text === ' ' && !menu.query)) {
            if (item && 'action' in item) {
              if (!batch.marked.delete(item.id)) batch.marked.add(item.id)
              if (key === 'insert') menu.move('pagedown', 1)
              draw()
            }
            keypress = keys.next()
            continue
          }
          let options = key === 'right' ? item?.options : undefined
          if (key === 'f8' && batch) {
            // Freeze the exact target IDs before showing the confirmation.
            if (batch.marked.size) options = batch.remove([...batch.marked])
            else if (item && 'action' in item) options = batch.remove([item.id])
          }
          if (options) {
            if (item) frame.focus = item.id
            frame.query = menu.query
            path.push({page: options, options: true})
            break
          }
          if (item && (key === 'right' || key === 'enter' || key === 'newline')) {
            frame.focus = item.id
            frame.query = menu.query
            if (key === 'right' && page.table && 'action' in item) {keypress = keys.next(); continue}
            if ('action' in item) return item.action
            path.push({page: item.page})
            break
          }
          keypress = keys.next()
          if (press.type === 'mouse') {
            if (panel && press.action === 'down') {
              const clicked = visible[press.row - firstRow]
              if (clicked) {menu.focus(clicked); draw()}
            } else if (menu.scroll(press.action, visible.length)) {
              draw()
            }
            continue
          }
          if (key === 'backspace') menu.backspace()
          else if (press.type === 'text') menu.filter(menu.query + sanitizeLine(press.text))
          else if (!menu.move(key ?? '', visible.length)) continue
          draw()
        }
      } finally {unwatch()}
    }
  } catch (error) {
    signal.throwIfAborted()
    throw error
  } finally {
    cancelled.abort()
    release()
    await keys.return?.()
    if (terminal) terminal.close()
    else display?.draw([])
  }
}

function listen(accept: (event: TerminalInputEvent) => void) {
  const input = process.stdin, raw = input.isRaw, flowing = input.readableFlowing
  const keyboard = new TerminalInput(accept)
  keyboard.open()
  return () => {
    keyboard.close()
    if (raw) input.setRawMode(true)
    if (flowing) input.resume()
  }
}
