import {isObject} from '../utils/object.ts'
import {once} from 'node:events'
import {retryMessage, type SessionEvent, type Value} from '../sdk/node/index.ts'

export type TerminalDisplay = (value: Value, port?: 'input' | 'output' | 'status') => Promise<void>

// Both interactive clients interpret the same structured output. Pipe and
// JSON consumers retain the original value.
export function chatEvent(value: unknown) {
  if (!isObject(value)) return
  switch (value.event) {
    case 'turn':
      if (value.phase === 'start' && typeof value.startedAt === 'number')
        return {event: 'turn', phase: 'start', startedAt: value.startedAt} as const
      if (value.phase === 'end')
        return {event: 'turn', phase: 'end', reply: typeof value.reply === 'string' ? value.reply : undefined} as const
      if (value.phase === 'interrupted') return {event: 'turn', phase: 'interrupted', text: '■ Interrupted'} as const
      if (value.phase === 'failed') return {event: 'turn', phase: 'failed', text: 'Failed: ' + (value.error || value.status)} as const
      break
    case 'notice':
      if (typeof value.text === 'string') return {event: 'notice', text: value.text} as const
      break
    case 'title':
      if (typeof value.title === 'string' && value.title.trim()) return {event: 'title', title: value.title.trim()} as const
      break
    case 'document':
      if (typeof value.path === 'string') return {event: 'document', path: value.path, text: 'Document · ' + value.path} as const
  }
}

// A port write can be a fragment. Finish the last terminal line when the
// observer leaves, including after an interrupted stream. Pipes receive the
// authored bytes exactly.
export class SessionOutput {
  readonly #stream: NodeJS.WriteStream
  #unfinished = false

  constructor(stream: NodeJS.WriteStream) {this.#stream = stream}

  async status(event: SessionEvent, display?: TerminalDisplay) {
    if (event.type === 'retry') {
      const text = retryMessage(event.value)
      if (display) await display(text, 'status')
      else {this.endLine(); console.error(text)}
    } else if (display && event.type === 'telemetry') {
      await display(event.value.status === 'running' ? 'Working…' : '', 'status')
    } else if (display && event.type === 'progress') {
      await display(event.value.detail || event.value.phase, 'status')
    }
  }

  async write(value: Value, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    const text = typeof value === 'string' ? value : JSON.stringify(value) + '\n'
    if (!text) return
    this.#unfinished = !!this.#stream.isTTY && !text.endsWith('\n')
    if (!this.#stream.write(text)) await once(this.#stream, 'drain', {signal})
  }

  endLine(): void {
    if (this.#unfinished) this.#stream.write('\n')
    this.#unfinished = false
  }

  [Symbol.dispose](): void {this.endLine()}
}
