import {EventEmitter, on} from 'node:events'
import {clipPlain, documentScrollTop, renderMarkdown, sanitizeMultiline, TerminalInput, TerminalScreen, wrapPlain, type TerminalInputEvent} from '../sdk/node/index.ts'
import {pdfLimits, pdfPreviewLines} from '../adapters/pdf/operation.ts'
import {mediaFormat} from '../utils/file-format.ts'
import type {RetainedPart} from '../adapters/content/parts.ts'

export class TerminalDocument {
  readonly title: string
  readonly #markdown: boolean
  readonly #text: string
  #top = 0
  #width = 0
  #lines: string[] = []
  #height = 1

  constructor(title: string, text: string, markdown = false) {
    this.title = title
    this.#markdown = markdown
    this.#text = sanitizeMultiline(text)
  }

  static supports(file: RetainedPart) {
    return file.mediaType.startsWith('text/') || mediaFormat(file.mediaType, file.filename).kind === 'pdf'
  }

  static async open(file: RetainedPart, read: (range?: string) => Promise<Response>, signal: AbortSignal) {
    const pdf = mediaFormat(file.mediaType, file.filename).kind === 'pdf'
    if (pdf && file.bytes > pdfLimits.bytes) throw new Error('The PDF exceeds the preview size limit')
    const limit = pdf ? pdfLimits.bytes : 256 * 1024
    const partial = file.bytes > limit
    const response = await read(partial ? 'bytes=0-' + (limit - 1) : undefined)
    if (partial && response.status !== 206 || response.headers.get('content-length') !== String(Math.min(file.bytes, limit))) {
      await response.body?.cancel()
      throw new Error('The document size differs from its attachment')
    }
    const bytes = await response.bytes()
    if (pdf) return new TerminalDocument(file.filename, (await pdfPreviewLines(bytes, signal)).join('\n'))
    const text = new TextDecoder('utf-8', {fatal: true}).decode(bytes, {stream: partial})
    if (text.includes('\0')) throw new Error('This document contains binary data')
    return new TerminalDocument(file.filename, text + (partial ? '\n\n[Preview limited to 256 KiB]' : ''), file.mediaType === 'text/markdown')
  }

  rows(width: number, height: number): string[] {
    if (width !== this.#width) {
      this.#width = width
      this.#lines = this.#markdown ? renderMarkdown(this.#text, width).map(row => row.styled) : wrapPlain(this.#text, width)
    }
    this.#height = Math.max(1, height - 2)
    const top = Math.min(this.#top, this.#end)
    const rows = [clipPlain(this.title, width), ...this.#lines.slice(top, top + this.#height)]
    while (rows.length < height - 1) rows.push('')
    rows.push(clipPlain('↑ ↓ scroll  ·  Esc close', width))
    return rows
  }

  get #end() {return Math.max(0, this.#lines.length - this.#height)}

  input(event: TerminalInputEvent) {
    this.#top = documentScrollTop(event, this.#top, this.#height, this.#end)
  }
}

// Keep navigation ordered during an asynchronous page read. Quit must also
// cancel that read, even if it is still waiting for the server.
export async function showDocument(view: {
  rows(width: number, height: number): string[]
  input(event: TerminalInputEvent, signal: AbortSignal): void | Promise<void>
}, signal: AbortSignal) {
  signal.throwIfAborted()
  const screen = new TerminalScreen()
  const close = new AbortController(), lifetime = AbortSignal.any([signal, close.signal])
  const draw = () => screen.draw(view.rows(screen.columns, screen.rows))
  const events = new EventEmitter()
  const input = new TerminalInput(event => {
    if (event.type === 'eof' || event.type === 'key' && ['escape', 'ctrl+d', 'ctrl+c'].includes(event.key)
      || event.type === 'text' && event.text === 'q') return close.abort()
    if (event.type === 'text') {
      if (event.text === ' ') events.emit('move', {type: 'key', key: 'pagedown'})
      if (event.text === 'b') events.emit('move', {type: 'key', key: 'pageup'})
    } else if (event.type === 'key' || event.type === 'mouse') events.emit('move', event)
  })
  const resize = screen.onResize(draw)
  try {
    screen.open()
    input.open()
    draw()
    for await (const [event] of on(events, 'move', {signal: lifetime})) {
      await view.input(event, lifetime)
      if (!lifetime.aborted) draw()
    }
  } catch (error) {
    signal.throwIfAborted()
    if (!close.signal.aborted) throw error
  } finally {resize(); input.close(); screen.close()}
}
