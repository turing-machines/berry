/// <reference path="./cliui.d.ts" />
import ui from 'cliui'
import {ANSI_RESET, sanitizeRow, type TerminalInputEvent, type TerminalScreen} from '../sdk/node/index.ts'
import {monochrome, terminalColorEnabled} from './terminal-rows.ts'
import type {MenuView} from './terminal-menu.ts'
import {TerminalDocument} from './terminal-document.ts'
import {cliNotice} from './output.ts'

export type SessionView = MenuView & {
  focusChat(): void
  open(open: (viewport: TerminalViewport, signal: AbortSignal) => Promise<void>): Promise<void>
  details(text: string): void
}
type Cursor = NonNullable<Parameters<TerminalScreen['draw']>[1]>
type Input = (event: TerminalInputEvent, sequence: string) => void
export type TerminalViewport = Pick<TerminalScreen, 'columns' | 'rows' | 'draw' | 'onResize' | 'copy'> & {
  listen(accept: Input, native?: boolean): () => void
}
type Pane = {
  stop: AbortController
  rows: readonly string[]
  accept?: Input
  native?: boolean
  document?: TerminalDocument
  cursor?: Cursor | undefined
  resize?: () => void
}
export type SessionManager = (view: SessionView, signal: AbortSignal) => Promise<void>

// On a narrow terminal the focused pane occupies the available cells.
function paneWidths(columns: number, leftVisible: boolean, rightVisible: boolean, focusLeft: boolean) {
  if (!leftVisible || !rightVisible || columns < 78)
    return {left: leftVisible && (!rightVisible || focusLeft) ? columns : 0, right: rightVisible && (!leftVisible || !focusLeft) ? columns : 0}
  const left = Math.floor((columns - 3) / 2)
  return {left, right: columns - left - 3}
}

function paneRows(left: readonly string[], right: readonly string[], widths: ReturnType<typeof paneWidths>) {
  if (!widths.right) return left
  if (!widths.left) return right
  const layout = ui({width: widths.left + widths.right + 3, wrap: false})
  for (let i = 0; i < Math.max(left.length, right.length); i++)
    layout.div({width: widths.left, text: sanitizeRow(left[i], widths.left)}, {width: 3, text: ' \x1b[2m│' + ANSI_RESET + ' '},
      {width: widths.right, text: sanitizeRow(right[i], widths.right)})
  return layout.toString().split('\n')
}

// One keyboard and screen belong to the operator. Pane changes never create a session.
export function terminalWorkspace(screen: TerminalScreen, connection: AbortSignal, sessions: SessionManager, refresh: () => void,
  notice: (message: string) => void) {
  let pane: Pane | undefined, sessionsPane: Pane | undefined, focused = false
  let chatVisible = true, panelVisible = false, swapped = false
  const tasks = new Set<Promise<void>>()
  const widths = () => paneWidths(screen.columns, swapped ? panelVisible : chatVisible, swapped ? chatVisible : panelVisible, focused === swapped)
  const panelWidth = () => {const size = widths(); return (swapped ? size.left : size.right) || screen.columns}
  const height = () => screen.rows - 1
  const resize = () => {
    const size = widths()
    if (swapped ? size.left : size.right) pane?.resize?.()
    refresh()
  }
  const focus = (panel: boolean) => {
    if (panel) panelVisible = true
    else chatVisible = true
    focused = panel
    resize()
  }
  const closePane = () => {
    pane?.stop.abort()
    sessionsPane?.stop.abort()
    sessionsPane = pane = undefined
    panelVisible = focused = false
    resize()
  }
  const run = (owner: Pane, work: Promise<void>, keep = false) => {
    const task = work.catch(error => {
      if (!connection.aborted && !owner.stop.signal.aborted) {
        notice(cliNotice(error))
        if (pane === owner) closePane()
      }
    }).finally(() => {
      tasks.delete(task)
      if (!keep && pane === owner) closePane()
      refresh()
    })
    tasks.add(task)
  }
  const showSessions = () => {
    if (sessionsPane) {
      if (pane !== sessionsPane) pane?.stop.abort()
      pane = sessionsPane
      focus(true)
      return
    }
    closePane()
    const owner: Pane = {stop: new AbortController(), rows: ['Sessions']}
    sessionsPane = pane = owner
    focus(true)
    const lifetime = AbortSignal.any([connection, owner.stop.signal])
    run(owner, sessions({
      get columns() {return panelWidth()}, get rows() {return height()},
      draw: rows => {owner.rows = rows; refresh()},
      onResize: draw => {owner.resize = draw; return () => {delete owner.resize}},
      listen: accept => {owner.accept = accept; return () => {delete owner.accept}},
      focusChat: () => focus(false),
      details: text => {
        pane = {stop: new AbortController(), rows: [], document: new TerminalDocument('Session details', text)}
        focus(true)
      },
      open: async open => {
        const child: Pane = {stop: new AbortController(), rows: ['Opening session…']}
        pane = child
        focus(true)
        try {
          await open({
            get columns() {return panelWidth()}, get rows() {return height()},
            draw: (rows, cursor) => {child.rows = rows; child.cursor = cursor; refresh()},
            listen: (accept, native = false) => {child.accept = accept; child.native = native; return () => {delete child.accept; delete child.native}},
            onResize: resize => {child.resize = resize; return () => {delete child.resize}},
            copy: text => screen.copy(text),
          }, AbortSignal.any([lifetime, child.stop.signal]))
        } catch (error) {
          if (!child.stop.signal.aborted) throw error
        } finally {
          if (pane === child) {pane = owner; focus(true)}
        }
      },
    }, lifetime))
  }
  const openDocument = (load: (signal: AbortSignal) => Promise<TerminalDocument>) => {
    closePane()
    const owner: Pane = {stop: new AbortController(), rows: ['Opening document…']}
    pane = owner
    focus(true)
    const lifetime = AbortSignal.any([connection, owner.stop.signal, AbortSignal.timeout(30000)])
    run(owner, load(lifetime).then(document => {owner.document = document}), true)
  }
  return {
    get active() {return panelVisible && chatVisible},
    get managing() {return focused && !!sessionsPane},
    get columns() {const size = widths(); return (swapped ? size.right : size.left) || screen.columns},
    get rows() {return height()},
    get chatOffset() {const size = widths(); return swapped && size.left && size.right ? size.left + 3 : 0},
    resize,
    draw(rows: readonly string[], cursor: Cursor) {
      const size = widths()
      const side = pane && panelVisible ? pane.document?.rows(panelWidth(), height()) ?? pane.rows : []
      const content = paneRows(swapped ? side : rows, swapped ? rows : side, size)
      const lines = Array.from({length: height()}, (_, i) => size.left || size.right ? content[i] ?? '' : '')
      lines.push('Alt+1 Left  ·  Alt+2 Right  ·  Alt+U Swap  ·  Tab Focus')
      const caret = focused ? pane?.cursor : chatVisible ? cursor : undefined
      const offset = focused !== swapped && size.left && size.right ? size.left + 3 : 0
      screen.draw(terminalColorEnabled() ? lines : lines.map(monochrome), caret && {...caret, col: caret.col + offset})
    },
    openDocument, closePane,
    settled() {return Promise.all(tasks)},
    input(event: TerminalInputEvent, sequence: string, document?: (signal: AbortSignal) => Promise<TerminalDocument>) {
      if (event.type === 'key') {
        if (event.key === 'alt+u') {swapped = !swapped; resize(); return true}
        if (event.key === 'alt+1' || event.key === 'alt+2') {
          if ((event.key === 'alt+1') === swapped) {
            if (!pane) showSessions()
            else {panelVisible = !panelVisible; focused = panelVisible; resize()}
          } else {chatVisible = !chatVisible; focused = !chatVisible && panelVisible; resize()}
          return true
        }
        if (event.key === 'ctrl+s') {showSessions(); return true}
        if (event.key === 'ctrl+o' && document) {openDocument(document); return true}
        if (event.key === 'tab' && chatVisible && panelVisible) {focus(!focused); return true}
      }
      if (!chatVisible && !panelVisible) return !(event.type === 'key' && (event.key === 'ctrl+c' || event.key === 'ctrl+d'))
      if (!pane || !panelVisible) return false
      const size = widths(), origin = size.left && size.right ? size.left + 3 : 0
      if (event.type === 'mouse' && (event.row > height() || origin && event.col > size.left && event.col <= origin)) return true
      const panel = event.type === 'mouse' ? (size.right > 0 && event.col > origin) !== swapped : focused
      if (event.type === 'mouse' && event.action === 'down' && panel !== focused) focus(panel)
      if (panel) {
        if (!pane.native && event.type === 'key' && (['ctrl+]', 'ctrl+d', 'ctrl+c'].includes(event.key) || event.key === 'escape' && (pane !== sessionsPane || !pane.accept))) {
          if (sessionsPane && pane !== sessionsPane) showSessions()
          else closePane()
        } else if (pane.document) pane.document.input(event)
        else pane.accept?.(event.type === 'mouse' ? {...event, col: event.col - (swapped ? 0 : origin)} : event, sequence)
        refresh()
        return true
      }
      return false
    },
  }
}
