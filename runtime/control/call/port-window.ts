import type {PortLimits} from '../../io/port.ts'
import type {Content} from '../../memory/content.ts'
import type {Logger} from '../../../utils/log.ts'
import {interrupted} from '../../../utils/promise.ts'
import {ObservationRefused} from '../observation-refused.ts'
import type {RetryNotice} from './notices.ts'
import type {ProgressNotice} from './notices.ts'
import type {TelemetryNotice} from './telemetry.ts'

type Direction = 'input' | 'output'
type Position = Readonly<{index: number; outputs: number}>
type Entry = Readonly<{index: number; content: Content}>
type StreamChunk = Readonly<{stream: AbortSignal; text: string; offset: number}>
const retainedTail = () => ({entries: new Map<number, Entry>(), count: 0, bytes: 0, dropped: 0})
const maxStreamChars = 64 * 1024

// Each port retains a bounded tail of committed writes. Observers share one
// order and one output drain. Reading an observation never consumes input.
export class PortWindow {
  readonly #prefix: string
  readonly #limits: PortLimits
  readonly #drain: (maxCount: number) => Promise<unknown>
  readonly #log: Logger | undefined
  readonly #tails = {input: retainedTail(), output: retainedTail()}
  readonly #waiting = new Set<() => void>()
  readonly #retries = new Set<RetryNotice>()
  #progress: ProgressNotice | undefined
  #progressSeq = 0
  #telemetry: TelemetryNotice | undefined
  #telemetrySeq = 0
  #activitySeq = 0
  readonly #streamChunks = new Map<number, StreamChunk>()
  #streamSeq = 0
  #streamChars = 0
  get observed() {return this.#waiting.size > 0}
  get #head() {return this.#tails.input.count + this.#tails.output.count}
  #drained = 0
  #pull: Promise<void> | undefined
  #ended = false

  constructor(activation: string, limits: PortLimits, drain: (maxCount: number) => Promise<unknown>, log?: Logger) {
    this.#prefix = activation + '.'
    this.#limits = limits
    this.#drain = drain
    this.#log = log
  }

  append(type: Direction, content: Content) {
    const tail = this.#tails[type]
    const ordinal = ++tail.count
    tail.entries.set(ordinal, {index: this.#head, content})
    tail.bytes += content.bytes
    while (tail.entries.size > this.#limits.messages || tail.bytes > this.#limits.bytes) {
      const first = ordinal - tail.entries.size + 1
      const entry = tail.entries.get(first)!
      tail.bytes -= entry.content.bytes
      tail.dropped = entry.index
      tail.entries.delete(first)
    }
    this.#wake()
  }

  end() {this.#ended = true; this.#wake()}

  #wake() {for (const wake of this.#waiting) wake()}

  // A retry is visible while the owner is waiting, including to a new
  // observer. It never consumes port capacity or advances a message cursor.
  retry(notice: RetryNotice) {
    this.#retries.add(notice)
    this.#wake()
    return () => {this.#retries.delete(notice)}
  }

  // Latest-value ephemeral progress slot. Coalesces automatically under slow
  // observers without allocating a queue or writing to storage.
  notifyProgress(notice: ProgressNotice) {
    this.#progress = notice
    this.#progressSeq++
    this.#wake()
  }

  // Latest-value ephemeral session budget & token telemetry slot.
  notifyTelemetry(notice: TelemetryNotice) {
    this.#telemetry = notice
    this.#telemetrySeq++
    this.#wake()
  }

  // Wake observers subscribed to committed child-call activity in History.
  notifyActivity() {
    this.#activitySeq++
    this.#wake()
  }

  // Ephemeral live token stream for observers. Never commits to History;
  // callers publish the complete text once when generation finishes.
  notifyStream(stream: AbortSignal, text: string, offset: number) {
    this.#streamChunks.set(this.#streamSeq++, {stream, text, offset})
    this.#streamChars += text.length
    if (this.#streamChars > maxStreamChars) for (const [seq, chunk] of this.#streamChunks) {
      if (this.#streamChars <= maxStreamChars || this.#streamChunks.size === 1) break
      this.#streamChars -= chunk.text.length
      this.#streamChunks.delete(seq)
    }
    this.#wake()
  }

  clearAttempt(call: string, stream: AbortSignal | undefined) {
    if (this.#progress?.call === call) this.#progress = undefined
    if (stream) for (const [seq, chunk] of this.#streamChunks) if (chunk.stream === stream) {
      this.#streamChars -= chunk.text.length
      this.#streamChunks.delete(seq)
    }
  }

  // An external cursor carries just the publication index. Find how many
  // outputs preceded it even if the corresponding input has since expired.
  #at(index: number): Position {
    const {entries, count, dropped} = this.#tails.output
    let left = count - entries.size
    let right = index <= dropped ? left : count
    while (left < right) {
      const mid = left + Math.ceil((right - left) / 2)
      if (entries.get(mid)!.index <= index) left = mid
      else right = mid - 1
    }
    return {index, outputs: left}
  }

  reader(includeInput = false, notices = false, start: 'oldest' | 'head' = 'oldest') {
    const window = this
    const seen = notices ? new WeakSet<RetryNotice>() : undefined
    let seenProgress = 0
    let seenTelemetry = 0
    let seenActivity = this.#activitySeq
    let seenStream = this.#streamSeq
    const {input, output} = this.#tails
    const earliest = () => Math.max(output.dropped, includeInput ? input.dropped : 0)
    let at = this.#at(start === 'head' ? this.#head : earliest())
    return {
      get position() {return window.#prefix + at.index},
      async read(signal: AbortSignal, after?: string) {
        signal.throwIfAborted()
        if (after !== undefined) {
          const index = Number(after.slice(window.#prefix.length))
          if (!Number.isSafeInteger(index) || index < 0 || index > window.#head || after !== window.#prefix + index)
            throw new ObservationRefused('Invalid session port position', 'INVALID_POSITION')
          at = window.#at(index)
        }
        for (;;) {
          signal.throwIfAborted()
          const first = earliest()
          if (at.index < first) {
            window.#log?.emit('warn', 'session.output.expired', {dropped: first - at.index})
            at = window.#at(first)
            throw new ObservationRefused('Earlier session events have expired. Reattach to read the available events.', 'OUTPUT_EXPIRED')
          }
          // Each publication advances exactly one port. Its global index
          // minus its output ordinal is its input ordinal, also after eviction.
          const outgoing = output.entries.get(at.outputs + 1)
          const incoming = includeInput ? input.entries.get(at.index - at.outputs + 1) : undefined
          const entry = incoming && (!outgoing || incoming.index < outgoing.index) ? incoming : outgoing
          if (entry) {
            // Keep the selected entry while the drain frees capacity. A fast
            // writer can replace it in a one-message window before we resume.
            const outputs = at.outputs + Number(entry === outgoing)
            if (outputs > window.#drained) {
              const previous = at
              await window.#consume(outputs, signal)
              if (at !== previous) continue
            }
            at = {index: entry.index, outputs}
            return {done: false as const, type: entry === outgoing ? 'output' as const : 'input' as const, value: entry.content.value}
          }
          // A cursor may skip buffered output. Its producer still needs the
          // capacity released before it can write the next value.
          if (output.count > window.#drained) {
            await window.#consume(output.count, signal)
            continue
          }
          if (window.#ended) return {done: true as const}
          if (seen) for (const notice of window.#retries) {
            if (seen.has(notice)) continue
            seen.add(notice)
            return {done: false as const, type: 'retry' as const, value: notice}
          }
          if (notices && window.#progress && window.#progressSeq !== seenProgress) {
            seenProgress = window.#progressSeq
            return {done: false as const, type: 'progress' as const, value: window.#progress}
          }
          if (notices && window.#telemetry && window.#telemetrySeq !== seenTelemetry) {
            seenTelemetry = window.#telemetrySeq
            return {done: false as const, type: 'telemetry' as const, value: window.#telemetry}
          }
          if (notices && window.#activitySeq !== seenActivity) {
            seenActivity = window.#activitySeq
            return {done: false as const, type: 'activity' as const, value: null}
          }
          if (notices && window.#streamSeq !== seenStream) {
            // Read only new chunks. Eviction or a withdrawn attempt can leave a gap.
            const chunks = window.#streamChunks
            if (!chunks.has(seenStream)) {
              const after = seenStream
              seenStream = window.#streamSeq
              for (const seq of chunks.keys()) if (seq > after) {seenStream = seq; break}
            }
            const first = chunks.get(seenStream)
            if (first) {
              let text = first.text
              for (let next = chunks.get(++seenStream); next?.stream === first.stream && next.offset === first.offset + text.length; next = chunks.get(++seenStream)) text += next.text
              return {done: false as const, type: 'stream' as const, stream: first.stream, offset: first.offset, value: text}
            }
          }
          const changed = Promise.withResolvers<void>()
          window.#waiting.add(changed.resolve)
          try {await interrupted(changed.promise, signal)}
          finally {window.#waiting.delete(changed.resolve)}
        }
      },
    }
  }
  async #consume(count: number, signal: AbortSignal) {
    while (this.#drained < count) {
      const want = count - this.#drained
      this.#pull ??= this.#drain(want).then(result => {
        this.#drained += typeof result === 'number' && result > 0 ? result : 1
      }).finally(() => {this.#pull = undefined})
      await interrupted(this.#pull, signal)
    }
  }
}
