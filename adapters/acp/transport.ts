import {ndJsonStream, type Stream, type AnyMessage} from '@agentclientprotocol/sdk'
import schema from '@agentclientprotocol/sdk/schema/schema.json' with {type: 'json'}
import type {ProcessHandle} from '../process/contract.ts'
import {documentValidator} from '../../utils/schema-document.ts'

const notificationSchema = JSON.stringify({$schema: schema.$schema, $defs: schema.$defs, $ref: '#/$defs/SessionNotification'})

// Protocol framing uses the official SDK. Computer remains the process owner;
// this connection holds only its exclusive protocol IO and bounded byte budget.
export class ACPTransport {
  readonly stream: Stream
  readonly #process: ProcessHandle
  readonly #lifetime = new AbortController()
  readonly #signal: AbortSignal
  #cursor = 0
  #bytes = 0
  #frames = 0
  #closing: Promise<void> | undefined
  #notification: (() => void) | undefined
  readonly #requests = new Map<string | number | null, string>()
  begin(): void {this.#bytes = 0; this.#frames = 0}
  pendingRequest(id: string | number | null): string | undefined { return this.#requests.get(id) }
  notificationHandled(): void { this.#notification?.() }
  constructor(process: ProcessHandle, signal: AbortSignal, limits: {frameBytes: number; outputBytes: number; totalBytes: number; frames?: number} = {frameBytes: 262144, outputBytes: 262145, totalBytes: 4 * 1048576}, correlate = false) {
    this.#process = process
    this.#signal = AbortSignal.any([signal, this.#lifetime.signal])
    const encoder = new TextEncoder(), decoder = new TextDecoder('utf-8', {fatal: true})
    // The SDK eagerly reads bytes even when its parsed-message queue is full.
    // Demand must reach the byte source. Keep framing and schemas SDK-owned;
    // one outstanding read may gather a complete bounded frame, then pauses IO
    // until the consumer asks for another message and admits this notification.
    let demand: ReturnType<typeof Promise.withResolvers<void>> | undefined = Promise.withResolvers<void>()
    const resume = () => {const waiting = demand; demand = undefined; waiting?.resolve()}
    const ready = async () => {
      this.#signal.throwIfAborted()
      while (demand) {await demand.promise; this.#signal.throwIfAborted()}
    }
    this.#signal.addEventListener('abort', resume, {once: true})
    const input = new ReadableStream<Uint8Array>({pull: async controller => {
      try {
        for (;;) {
          await ready()
          const page = await process.observe(this.#cursor, 1000, this.#signal)
          await ready()
          if (page.truncated || page.timedOut || page.cursor < this.#cursor)
            throw new Error('ACP process output is incomplete; no protocol recovery was attempted')
          this.#bytes += Buffer.byteLength(page.stdout) + Buffer.byteLength(page.stderr)
          // Framing pressure is bounded before the SDK allocates parsed requests
          // or starts handlers. JSON strings cannot contain literal newlines.
          for (const character of page.stdout) if (character === '\n') this.#frames++
          if (this.#bytes > limits.totalBytes || this.#frames > (limits.frames ?? 1024)) throw new Error('ACP process output exceeds the turn allowance')
          this.#cursor = page.cursor
          await process.discard(this.#cursor)
          if (page.stdout) controller.enqueue(encoder.encode(page.stdout))
          if (page.state === 'exited' && !page.more) {controller.close(); return}
          if (page.stdout) return
        }
      } catch (error) {controller.error(error)}
    }, cancel: () => {this.#lifetime.abort()}}, {highWaterMark: 1})
    const output = new WritableStream<Uint8Array>({write: async bytes => {
      this.#signal.throwIfAborted()
      if (bytes.byteLength > limits.outputBytes) throw new Error('ACP output frame exceeds its allowance')
      // A write lasts as long as this connection, within the process owner's
      // operation allowance. A two-second bound failed a live agent's setup
      // whenever a busy host delayed its owner's answer.
      const text = decoder.decode(bytes), deadline = AbortSignal.any([this.#signal, AbortSignal.timeout(35000)])
      // Computer's native and cross-host command envelopes stay bounded. This
      // connection owns exclusive stdin, so one JSON line can cross several
      // writes without interleaving. Partial writes are never repeated.
      if (bytes.byteLength <= 262145) await process.write(text, false, deadline)
      else for (let offset = 0; offset < text.length;) {
        let end = Math.min(offset + 65536, text.length)
        if (end < text.length && /[\uD800-\uDBFF]/u.test(text[end - 1]!)) end--
        await process.write(text.slice(offset, end), false, deadline)
        offset = end
      }
    }}, {highWaterMark: 1})
    const stream = ndJsonStream(output, input, {maxMessageBytes: limits.frameBytes})
    // The SDK dispatches notifications concurrently. A process read can contain
    // many tiny text frames: hold the next frame until this update's original
    // admission settles, instead of overflowing the resource's bounded queue.
    // Requests remain concurrent so a permission cannot block its own response.
    const reader=stream.readable.getReader()
    const readable=new ReadableStream<AnyMessage>({pull:async controller=>{
      try {
        this.#signal.throwIfAborted()
        resume()
        const {value:message,done}=await reader.read()
        demand ??= Promise.withResolvers<void>()
        if (done) {controller.close(); return}
        if (!('method' in message) || 'id' in message || message.method!=='session/update') {controller.enqueue(message);return}
        this.#signal.throwIfAborted()
        // The SDK swallows rejected notifications before invoking our handler.
        // Refuse them before opening a barrier that no handler could release.
        if (message.jsonrpc !== '2.0' || documentValidator(notificationSchema)(message.params)) throw new Error('Invalid ACP session update')
        let abort:()=>void=()=>{}
        const handled=new Promise<void>((resolve,reject)=>{
          this.#notification=resolve
          abort=()=>reject(new Error('ACP notification admission was interrupted'))
          this.#signal.addEventListener('abort',abort,{once:true})
        })
        controller.enqueue(message)
        // Backpressure has one bound: the admitted operation's lifetime. A
        // healthy History write may exceed a wall-clock UI latency target.
        try {await handled} finally {this.#signal.removeEventListener('abort',abort);this.#notification=undefined}
      } catch (error) {controller.error(error)}
    }, cancel: reason => reader.cancel(reason)}, {highWaterMark: 0})
    if (!correlate) this.stream = {writable:stream.writable,readable}
    else {
      // Observe the SDK's actual envelopes, not invented IDs or another JSON
      // parser. Only this live connection owns request-scoped interactions.
      const writer = stream.writable.getWriter()
      this.stream = {
        writable: new WritableStream<AnyMessage>({write: async message => {
          if ('method' in message && 'id' in message) {
            if (this.#requests.size >= 32 || this.#requests.has(message.id)) throw new Error('ACP pending request allowance exceeded')
            this.#requests.set(message.id, message.method)
          }
          try {await writer.write(message)} catch (error) {
            if ('method' in message && 'id' in message) this.#requests.delete(message.id)
            throw error
          }
        }, close: () => writer.close(), abort: reason => writer.abort(reason)}),
        readable: readable.pipeThrough(new TransformStream<AnyMessage, AnyMessage>({transform: (message, controller) => {
          if (!('method' in message)) this.#requests.delete(message.id)
          controller.enqueue(message)
        }})),
      }
    }
  }
  close(): Promise<void> {
    this.#lifetime.abort()
    this.#requests.clear()
    return this.#closing ??= (async () => {
      await this.#process.stop()
      await this.#process.done
      if (this.#process.cleanupFailure) throw new Error('ACP process cleanup is unconfirmed')
    })()
  }
}
