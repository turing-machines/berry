import {randomUUID} from 'node:crypto'
import {readResponseMessage} from '../adapters/content/response.ts'
import {ANSI_RESET, clipPlain, displayWidth, LineEditor, renderMarkdown, sanitizeLine, sanitizeMultiline, ScrollableTranscript,
  TerminalInput, TerminalScreen, wrapPlain, type StyledRow, type TerminalInputEvent, type Value} from '../sdk/node/index.ts'
import {monochrome, terminalColorEnabled} from './terminal-rows.ts'
import {terminalWorkspace, type TerminalViewport, type SessionManager} from './terminal-workspace.ts'
import type {TerminalDocument} from './terminal-document.ts'
import {actionLabel, sessionActions} from './session-actions.ts'
import {displaySessionId} from '../sdk/client/session-control.ts'
import {chatEvent, type TerminalDisplay} from './session-output.ts'
import {cliNotice, messageLine} from './output.ts'

type Page = NonNullable<ReturnType<typeof sessionActions>>
type Message = {role: 'user' | 'assistant' | 'menu'; text: string; start: number}
const accent = '\x1b[36m', dim = '\x1b[2m', bold = '\x1b[1m'
const plainRow = (plain: string): StyledRow => ({styled: plain, plain})
let redraw: (() => void) | undefined
export function redrawTerminal(): void {redraw?.()}

// The operator owns the terminal and its draft while the runtime owns every
// published message. A nested session view borrows the terminal, not this state.
export class TerminalChat {
  readonly #id: string
  readonly #sessions: SessionManager | undefined
  readonly #editor = new LineEditor()
  readonly #transcript = new ScrollableTranscript()
  readonly #messages: Message[] = []
  readonly #rows: StyledRow[] = []
  #width = 0
  #laidOut = 0
  #streaming = false
  #page: Page | undefined
  #workspace: ReturnType<typeof terminalWorkspace> | undefined
  #document: ((signal: AbortSignal) => Promise<TerminalDocument>) | undefined
  #status = ''

  constructor(id: string, sessions?: SessionManager) {this.#id = displaySessionId(id); this.#sessions = sessions}

  get managingSessions(): boolean {return this.#workspace?.managing ?? false}

  document(title: string, load: (signal: AbortSignal) => Promise<TerminalDocument>, live: boolean) {
    this.#document = load
    this.notice('Document · ' + sanitizeLine(title))
    if (live && !this.managingSessions) this.#workspace?.openDocument(load)
  }

  notice(text: string) {this.#append('menu', text); this.#streaming = false}

  #receive(value: Value, port: 'input' | 'output' | 'status') {
    if (port === 'status') {this.#status = sanitizeLine(value); return}
    if (port === 'input') this.#page = undefined
    const event = port === 'output' && chatEvent(value)
    if (event) {
      if (event.event === 'title') return
      if ('text' in event) this.notice(event.text)
      else if (event.phase === 'end' && event.reply && (!this.#streaming || this.#messages.at(-1)?.text !== event.reply))
        this.#append('assistant', event.reply)
      this.#streaming = false
      this.#status = 'phase' in event && event.phase === 'start' ? 'Working…' : ''
      return
    }
    const page = this.#sessions && port === 'output' && sessionActions(value)
    const response = port === 'output' && readResponseMessage(value)
    if (page) {
      this.#page = page
      this.#append('menu', [page.title, ...page.actions.map(actionLabel)].join('\n'))
    } else if (port === 'output' && typeof value === 'string' && this.#streaming) {
      if (!value) return
      const last = this.#messages.at(-1)!
      last.text += value
      this.#laidOut = Math.min(this.#laidOut, this.#messages.length - 1)
    } else if (response && response.type === 'response.completed' && typeof response.response.content === 'string') {
      this.#append(response.response.role ?? 'assistant', response.response.content)
    } else {
      this.#append(port === 'input' ? 'user' : 'assistant', typeof value === 'string' ? value : JSON.stringify(value))
    }
    this.#streaming = port === 'output' && typeof value === 'string'
    this.#status = port === 'input' ? 'Waiting for reply…' : ''
  }

  #append(role: Message['role'], text: string) {
    this.#messages.push({role, text, start: this.#rows.length})
  }

  #layout(width: number) {
    if (width !== this.#width) {this.#width = width; this.#laidOut = 0}
    if (this.#laidOut === this.#messages.length) return
    const first = this.#messages[this.#laidOut]!
    this.#rows.length = this.#laidOut ? first.start : 0
    for (let i = this.#laidOut; i < this.#messages.length; i++) {
      const item = this.#messages[i]!
      item.start = this.#rows.length
      if (i) this.#rows.push(plainRow(''))
      if (item.role === 'menu') {
        for (const line of wrapPlain(item.text, width)) this.#rows.push(plainRow(line))
        continue
      }
      const label = messageLine(item.role, '')
      const style = item.role === 'user' ? accent + bold : bold
      const lines = item.role === 'assistant' ? renderMarkdown(item.text, width) : wrapPlain(item.text, width).map(plainRow)
      if (lines.length === 1 && displayWidth(label + lines[0]!.plain) <= width) {
        const line = lines[0]!
        this.#rows.push({styled: style + label + ANSI_RESET + line.styled, plain: label + line.plain})
      } else {
        this.#rows.push({styled: style + label.trimEnd() + ANSI_RESET, plain: label.trimEnd()})
        for (const line of lines) this.#rows.push(line)
      }
    }
    this.#laidOut = this.#messages.length
  }

  async attach(observe: (signal: AbortSignal, display: TerminalDisplay) => Promise<void>,
    send: (line: string, request: string, signal: AbortSignal) => Promise<unknown>, signal: AbortSignal, stop = new AbortController(), viewport?: TerminalViewport) {
    const connection = AbortSignal.any([signal, stop.signal])
    const terminal = viewport ? undefined : new TerminalScreen(process.stdout, {focus: false})
    const screen = viewport ?? terminal!
    const editor = this.#editor, transcript = this.#transcript
    let chosen: Page | undefined, frame: NodeJS.Immediate | undefined, pending = Promise.resolve()
    const draw = () => {
      if (connection.aborted) return
      const width = this.#workspace?.columns ?? screen.columns, height = this.#workspace?.rows ?? screen.rows
      this.#layout(width)
      const box = editor.layout(width - 1, Math.min(6, height - 6))
      const title = ' Message '
      const footer = [accent + '╭─' + title + '─'.repeat(width - title.length - 3) + '╮' + ANSI_RESET]
      for (const line of box.visible) {
        footer.push(accent + '│ ' + ANSI_RESET + line + ' '.repeat(Math.max(0, width - 4 - displayWidth(line))) + accent + ' │' + ANSI_RESET)
      }
      footer.push(accent + '╰' + '─'.repeat(width - 2) + '╯' + ANSI_RESET)
      const keys = (viewport ? 'Esc sessions  ·  Tab switch  ·  ' : this.#workspace?.active ? 'Tab switch  ·  ' : '')
        + (this.#document && this.#workspace ? 'Ctrl+O document  ·  ' : '') + (this.#page?.actions.length ? 'Ctrl+G choose  ·  ' : '')
        + (this.#sessions ? 'Ctrl+S sessions  ·  ' : '') + 'Enter send  ·  Alt+Enter newline  ·  Ctrl+D leave'
      footer.push(dim + clipPlain(this.#status || keys, width) + ANSI_RESET)
      const prefix = Array.from(box.visible[box.cursorRow] ?? '').slice(0, box.cursorCol).join('')
      const cursor = {row: height - box.visible.length - 1 + box.cursorRow, col: 3 + displayWidth(prefix), visible: true}
      const body = Math.max(0, height - footer.length - 1)
      const rows = [bold + 'Berry' + ANSI_RESET + dim + '  /  ' + this.#id + ANSI_RESET]
      rows.push(...transcript.slice(this.#rows, body, (plain, start, end) => {
        const chars = Array.from(plain)
        return chars.slice(0, start).join('') + '\x1b[7m' + chars.slice(start, end).join('') + ANSI_RESET + chars.slice(end).join('')
      }))
      rows.push(...footer)
      if (this.#workspace) this.#workspace.draw(rows, cursor)
      else screen.draw(terminalColorEnabled() ? rows : rows.map(monochrome), cursor)
    }
    const refresh = () => {if (!frame) frame = setImmediate(() => {frame = undefined; draw()})}
    const accept = (event: TerminalInputEvent, sequence: string) => {
      if (connection.aborted) return
      if (event.type === 'eof') {stop.abort(); return}
      if (this.#workspace?.input(event, sequence, this.#document)) return
      if (event.type === 'text') editor.insert(event.text)
      if (event.type === 'mouse') {
        const {copied} = transcript.handleMouse(event.action, event.col - (this.#workspace?.chatOffset ?? 0), event.row - 1)
        if (copied) screen.copy(copied)
      }
      if (event.type === 'key') switch (event.key) {
        case 'ctrl+c': case 'ctrl+d': stop.abort(); return
        case 'ctrl+g':
          if (editor.empty && this.#page?.actions.length) {chosen = this.#page; stop.abort()}
          return
        case 'enter': {
          const line = editor.draft
          editor.submit()
          transcript.scrollToBottom()
          const request = randomUUID()
          pending = pending.then(async () => {
            if (connection.aborted) return
            try {await send(line, request, AbortSignal.any([connection, AbortSignal.timeout(60000)]))}
            catch (error) {
              if (!connection.aborted) {this.notice(cliNotice(error) + '\nRequest ' + request); refresh()}
            }
          })
          break
        }
        case 'up': editor.historyPrev(); break
        case 'down': editor.historyNext(); break
        case 'pageup': case 'scroll+up': transcript.scrollBy(transcript.bodyRows); break
        case 'pagedown': case 'scroll+down': transcript.scrollBy(-transcript.bodyRows); break
        case 'ctrl+home': transcript.scrollToTop(); break
        case 'ctrl+end': transcript.scrollToBottom(); break
        case 'ctrl+l': terminal?.invalidate(); break
        default: editor.edit(event.key)
      }
      refresh()
    }
    const listen = () => {
      if (viewport) return viewport.listen(accept)
      const keyboard = new TerminalInput(accept)
      keyboard.open()
      return () => keyboard.close()
    }
    let releaseInput = () => {}
    const repaint = () => {terminal?.invalidate(); refresh()}
    const previous = redraw
    const resize = screen.onResize(() => {if (this.#workspace) this.#workspace.resize(); else refresh()})
    let completed = false
    try {
      terminal?.open(); releaseInput = listen()
      if (terminal && this.#sessions)
        this.#workspace = terminalWorkspace(terminal, connection, this.#sessions, refresh, text => this.notice(text))
      draw()
      if (!viewport) {redraw = repaint; process.on('warning', repaint)}
      await observe(connection, async (value, port = 'output') => {this.#receive(value, port); refresh()})
      if (this.managingSessions) await this.#workspace?.settled()
      completed = !connection.aborted
    } catch (error) {if (!stop.signal.aborted || signal.aborted) throw error}
    finally {
      stop.abort()
      this.#workspace?.closePane()
      await Promise.all([pending, this.#workspace?.settled()])
      this.#workspace = undefined
      if (frame) clearImmediate(frame)
      resize(); process.off('warning', repaint)
      if (redraw === repaint) redraw = previous
      releaseInput(); terminal?.close()
      // The alternate screen disappears on exit. Keep authored line breaks
      // and the final result in the operator's permanent scrollback.
      if (completed && !viewport) {
        for (const item of this.#messages) {
          const text = sanitizeMultiline(item.text)
          const line = item.role === 'menu' ? text : messageLine(item.role, text)
          process.stdout.write(line.endsWith('\n') ? line : line + '\n')
        }
      }
    }
    return chosen
  }
}
