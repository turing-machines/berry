import {Content} from '../memory/content.ts'

export type PortLimits = Readonly<{messages: number; bytes: number}>
export type PortView = Readonly<{messages: number; bytes: number; ended: boolean; waiting: boolean}>
export type PortState = Readonly<{ended: boolean; values: readonly Content[]}>
export type PortChange = Readonly<{state: PortState; apply(): void}>
const emptyQueue: readonly Content[] = Object.freeze([])
const portFrameBytes = 64, referenceBytes = 84
// EOF observes a drained, closed port. There is no message left to commit.
const eof = Object.freeze({content: null})

// Capacity refusal admits no value. The caller may wait outside acceptance;
// closure, invalid values and failed commits must never enter that retry path.
export class PortFull extends Error {
  constructor(unit: 'messages' | 'bytes', requested: number, limit: number) {
    super(`Port capacity exceeded: ${requested} ${unit} would exceed the limit of ${limit}. Drain queued messages or reduce the message size before sending.`)
  }
}

export class PortClosed extends Error {
  readonly reason = 'PORT_CLOSED'
  constructor() {super('Port input is closed')}
}

export class PortReadPending extends Error {
  constructor() {super('Port already has a waiting receiver')}
}

export function portLimits(limits: PortLimits): PortLimits {
  const {messages, bytes} = limits
  if ([messages, bytes].some(value => !Number.isSafeInteger(value) || value < 1)) throw new Error('Invalid port limits')
  return Object.freeze({messages, bytes})
}

export class Port {
  static checkpointBytes(limits: PortLimits): number {return limits.messages * referenceBytes + portFrameBytes}
  static checkpointMessages(bytes: number): number {return Math.floor((bytes - portFrameBytes) / referenceBytes)}

  readonly #limits: PortLimits
  readonly #valueBytes: number
  #queue: readonly Content[] = emptyQueue
  #bytes = 0
  #ended = false
  #ready: (() => void) | undefined
  #writer: (() => void) | undefined

  constructor(limits: PortLimits, valueBytes: number, state?: PortState) {
    this.#limits = portLimits(limits)
    this.#valueBytes = Math.min(valueBytes, this.#limits.bytes)
    if (!state) return
    // Count only the immutable messages this port will actually drain.
    const {values, ended} = state, count = values.length
    this.#ended = ended
    if (!count) return
    if (count > this.#limits.messages) throw new PortFull('messages', count, this.#limits.messages)
    const queue = new Array<Content>(count)
    for (let i = 0; i < count; i++) {
      const item = values[i]!
      if (item.bytes > this.#valueBytes) throw new PortFull('bytes', item.bytes, this.#valueBytes)
      const entry = Content.verify(item, this.#valueBytes)
      this.#bytes += entry.bytes
      if (this.#bytes > this.#limits.bytes) throw new PortFull('bytes', this.#bytes, this.#limits.bytes)
      queue[i] = entry
    }
    this.#queue = Object.freeze(queue)
  }

  get view(): PortView {
    return Object.freeze({messages: this.#queue.length, bytes: this.#bytes,
      ended: this.#ended, waiting: this.#ready !== undefined})
  }

  get state(): PortState {return {ended: this.#ended, values: this.#queue}}

  enqueue(input: Content): PortChange {
    const entry = Content.verify(input, this.#valueBytes)
    if (this.#ended) throw new PortClosed()
    const exceeded = this.#overflow(entry.bytes)
    if (exceeded) throw exceeded
    return this.#appendBatch([entry], entry.bytes)
  }

  #appendBatch(entries: readonly Content[], bytes: number): PortChange {
    const values = Object.freeze([...this.#queue, ...entries])
    return {state: {ended: false, values}, apply: () => {this.#queue = values; this.#bytes += bytes; this.#ready?.()}}
  }

  // Atomically transfer the longest buffered prefix that fits into `target` so
  // output forwarding commits queued fragments in one transaction.
  transferTo(target: Port): {values: readonly Content[]; source: PortChange; target: PortChange} | {blocked: Content} | typeof eof | null {
    if (!this.#queue.length) return this.#ended ? eof : null
    if (target.#ended) throw new PortClosed()
    let count = 0, bytes = 0
    for (const item of this.#queue) {
      const entry = Content.verify(item, target.#valueBytes)
      if (target.#queue.length + count >= target.#limits.messages || target.#bytes + bytes + entry.bytes > target.#limits.bytes) {
        if (!count) return {blocked: entry}
        break
      }
      bytes += entry.bytes
      count++
    }
    const values = count === this.#queue.length ? this.#queue : Object.freeze(this.#queue.slice(0, count))
    return {values, source: this.#take(count, bytes, this.#ended), target: target.#appendBatch(values, bytes)}
  }

  dequeue(): (PortChange & Readonly<{content: Content}>) | typeof eof | null {
    const entry = this.#queue[0]
    if (!entry) return this.#ended ? eof : null
    return {...this.#take(1, entry.bytes, this.#ended), content: entry}
  }

  dequeueBatch(maxCount: number): (PortChange & Readonly<{count: number}>) | typeof eof | null {
    if (!this.#queue.length) return this.#ended ? eof : null
    const count = Math.min(Math.max(1, maxCount), this.#queue.length)
    let bytes = 0
    for (let i = 0; i < count; i++) bytes += this.#queue[i]!.bytes
    return {...this.#take(count, bytes, this.#ended), count}
  }

  // One exchange consumes an ordered prefix within the invocation value bound.
  // Included messages and any requested closure are committed with the caller's
  // continuation. Inputs accepted after that decision belong to a later turn.
  poll(sealIfEmpty: boolean): PortChange & {values: readonly Content[]} {
    let count = 0, bytes = 0
    for (const item of this.#queue) {
      if (count && bytes + item.bytes + count + 2 > this.#valueBytes) break
      bytes += item.bytes
      count++
    }
    const ended = this.#ended || sealIfEmpty && count === 0
    const values = count === this.#queue.length ? this.#queue : this.#queue.slice(0, count)
    return {...this.#take(count, bytes, ended), values}
  }

  #take(count: number, bytes: number, ended: boolean): PortChange {
    const values = count === this.#queue.length ? emptyQueue : Object.freeze(this.#queue.slice(count))
    return {state: {ended, values}, apply: () => {
      this.#queue = values
      this.#bytes -= bytes
      if (ended && !this.#ended) this.end()
      else if (count) this.#writer?.()
    }}
  }

  // Readiness reserves nothing. The acceptance owner must retry enqueue after
  // waking. Checking capacity and registering the waiter share one JS turn.
  async writable(input: Content, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    const {bytes} = Content.verify(input, this.#valueBytes)
    signal.throwIfAborted()
    if (this.#writer) throw new Error('Port already has a waiting sender')
    if (this.#ended) throw new PortClosed()
    if (!this.#overflow(bytes)) return
    await this.#wait(signal, wake => {
      this.#writer = wake && (() => {if (this.#ended || !this.#overflow(bytes)) wake()})
    })
    signal.throwIfAborted()
    if (this.#ended) throw new PortClosed()
  }

  #overflow(bytes: number): PortFull | undefined {
    if (this.#queue.length >= this.#limits.messages) return new PortFull('messages', this.#queue.length + 1, this.#limits.messages)
    if (bytes > this.#limits.bytes - this.#bytes) return new PortFull('bytes', this.#bytes + bytes, this.#limits.bytes)
  }

  // Waiting observes availability only. The Call commits dequeue and its next
  // continuation together; a notification is never an input receipt.
  wait(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    if (this.#ready) return Promise.reject(new PortReadPending())
    if (this.#queue.length || this.#ended) return Promise.resolve()
    return this.#wait(signal, wake => {this.#ready = wake})
  }

  #wait(signal: AbortSignal, listen: (wake?: () => void) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      const finish = () => {
        listen()
        signal.removeEventListener('abort', finish)
        if (signal.aborted) reject(signal.reason)
        else resolve()
      }
      listen(finish)
      signal.addEventListener('abort', finish, {once: true})
    })
  }

  end(): void {
    this.#ended = true
    // EOF closes admission, not accepted data. Buffered messages drain first.
    this.#ready?.()
    this.#writer?.()
  }
}
