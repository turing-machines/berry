import type { HeadName } from '../core/block.ts'
import type { JsonValue } from '../core/codec.ts'
import type { MachineEvent } from '../machine/machine.ts'

export type EventRecord = Readonly<{
  sequence: number
  head: HeadName
  event: JsonValue
}>

type Waiter = Readonly<{
  head: HeadName
  after: number
  resolve(records: readonly EventRecord[]): void
  timer: ReturnType<typeof setTimeout>
  signal?: AbortSignal
  abort?: () => void
}>

export class EventLog {
  private readonly capacity: number
  private readonly records: EventRecord[] = []
  private readonly waiters = new Set<Waiter>()
  private sequence = 0

  constructor(capacity = 1_024) {
    this.capacity = capacity
  }

  observe = (source: MachineEvent): void => {
    this.sequence += 1
    const record = Object.freeze({
      sequence: this.sequence,
      head: source.head,
      event: wireEvent(source),
    })
    this.records.push(record)
    if (this.records.length > this.capacity) this.records.splice(0, this.records.length - this.capacity)
    for (const waiter of [...this.waiters]) {
      const ready = this.since(waiter.head, waiter.after)
      if (ready.length > 0) this.finish(waiter, ready)
    }
  }

  current(): number {
    return this.sequence
  }

  since(head: HeadName, after: number): readonly EventRecord[] {
    return Object.freeze(this.records.filter((record) => record.head === head && record.sequence > after))
  }

  async wait(head: HeadName, after: number, timeoutMs: number, signal?: AbortSignal): Promise<readonly EventRecord[]> {
    const ready = this.since(head, after)
    if (ready.length > 0 || timeoutMs === 0 || signal?.aborted === true) return ready
    return new Promise((resolve) => {
      const abort = (): void => this.finish(waiter, [])
      const waiter: Waiter = {
        head,
        after,
        resolve,
        timer: setTimeout(() => this.finish(waiter, []), timeoutMs),
        ...(signal === undefined ? {} : { signal, abort }),
      }
      this.waiters.add(waiter)
      signal?.addEventListener('abort', abort, { once: true })
    })
  }

  close(): void {
    for (const waiter of [...this.waiters]) this.finish(waiter, [])
  }

  private finish(waiter: Waiter, records: readonly EventRecord[]): void {
    if (!this.waiters.delete(waiter)) return
    clearTimeout(waiter.timer)
    if (waiter.signal !== undefined && waiter.abort !== undefined) waiter.signal.removeEventListener('abort', waiter.abort)
    waiter.resolve(records)
  }
}

function wireEvent(source: MachineEvent): JsonValue {
  if (source.kind === 'settled') return { kind: 'settled', tip: source.tip }
  if (source.kind === 'status') return {
    kind: 'status',
    status: source.status,
    ...(source.tool === undefined ? {} : { tool: source.tool }),
  }
  if (source.kind === 'fault') return { kind: 'fault', fault: source.fault }
  const event = source.event
  if (event.kind === 'media') return { kind: 'media', mediaType: event.mediaType, size: event.bytes.byteLength }
  return event as JsonValue
}
