import { History } from '../history/history.ts'
import { immutable, type Json } from '../memory/value.ts'
import { Execution, executionStatus, type ExecutionView } from './execution.ts'
import { readEvent, type Event } from './events.ts'
import type { Clock } from './clock.ts'

export type ExecutionQuery = Readonly<{ rootId?: string; target?: string; roots?: boolean; active?: boolean; reverse?: boolean; after?: number; limit?: number }>
type Activity = Readonly<{ startedAt: number; updatedAt: number; revision: number; input: string | null }>

// Disposable indexes over accepted events. Control publishes only after the
// journal acknowledges the complete transition; queries never admit work.
export class Executions {
  readonly #history: History
  readonly #clock: Clock
  readonly #executions = new Map<string, Execution>()
  readonly #ids: string[] = []
  readonly #roots: string[] = []
  readonly #active = new Set<string>()
  readonly #trees = new Map<string, string[]>()
  readonly #targets = new Map<string, string[]>()
  readonly #requests = new Map<string, string>()
  readonly #next = new Map<string, string>()
  readonly #latest = new Map<string, string>()
  readonly #first = new Map<string, string>()
  readonly #owners = new Map<string, Readonly<{ id: string; revision: number }>>()
  readonly #calls = new Map<string, string[]>()
  readonly #sequences = new Map<string, number[]>()
  readonly #activity = new Map<string, Activity>()

  constructor(history: History, clock: Clock) { this.#history = history; this.#clock = clock }
  get(id: string): Execution | undefined { return this.#executions.get(id) }
  has(id: string): boolean { return this.#executions.has(id) }
  owner(callId: string): string | undefined { return this.#owners.get(callId)?.id }
  atCall(callId: string): Promise<ExecutionView> {
    const owner = this.#owners.get(callId)
    if (!owner) throw new Error('Unknown call')
    return this.at(owner.id, owner.revision)
  }
  request(requestId: string): string | undefined { return this.#requests.get(requestId) }
  next(id: string): string | undefined { return this.#next.get(id) }
  first(id: string): string { this.view(id); return this.#first.get(id)! }
  latest(id: string): string { return this.#latest.get(this.first(id))! }
  activity(id: string): Activity { return this.#activity.get(this.first(this.view(id).rootId))! }
  all(): readonly ExecutionView[] { return this.#ids.map(id => this.view(id)) }
  view(id: string): ExecutionView {
    const execution = this.#executions.get(id)
    if (!execution) throw new Error(`Unknown execution: ${id}`)
    return execution.view
  }

  list(query: ExecutionQuery = {}) {
    const active = !query.reverse && query.active && query.rootId === undefined && query.target === undefined ? this.#active : undefined
    const ids = query.rootId !== undefined ? this.#trees.get(query.rootId) ?? []
      : query.target !== undefined ? this.#targets.get(query.target) ?? []
      : query.roots ? this.#roots : this.#ids
    const size = active?.size ?? ids.length, iterator = active?.values()
    // In reverse order the cursor is an exclusive upper index. Appending new
    // work cannot shift a page already being traversed.
    const after = query.after ?? (query.reverse ? size : 0), limit = query.limit ?? 64
    this.#page(after, limit, size)
    if (iterator) for (let index = 0; index < after; index++) iterator.next()
    const items: ExecutionView[] = []
    let cursor = after
    const end = query.reverse ? Math.max(0, after - limit) : Math.min(size, after + limit)
    while (query.reverse ? cursor > end : cursor < end) {
      const index = query.reverse ? --cursor : cursor++
      const execution = this.view(iterator ? iterator.next().value! : ids[index]!)
      if (query.roots && execution.parentCallId !== null || query.active && execution.outcome
        || query.target !== undefined && execution.target.id !== query.target) continue
      items.push(execution)
    }
    return Object.freeze({ items: Object.freeze(items), cursor, more: query.reverse ? cursor > 0 : cursor < size })
  }

  publish(events: readonly Event[], changed: ReadonlyMap<string, Execution>, sequence: number): void {
    for (const [id, execution] of changed) {
      this.#executions.set(id, execution)
      let sequences = this.#sequences.get(id)
      if (!sequences) { sequences = []; this.#sequences.set(id, sequences) }
      sequences.push(sequence)
    }
    for (const event of events) {
      const id = event.executionId
      if (event.type === 'execution.started') {
        this.#ids.push(id)
        this.#active.add(id)
        if (event.parentCallId === null) this.#roots.push(id)
        for (const [index, key] of [[this.#trees, event.rootId], [this.#targets, event.target.id]] as const) {
          let ids = index.get(key)
          if (!ids) { ids = []; index.set(key, ids) }
          ids.push(id)
        }
        const first = event.previousExecutionId === undefined ? id : this.#first.get(event.previousExecutionId)!
        this.#first.set(id, first)
        this.#latest.set(first, id)
        if (event.previousExecutionId !== undefined) this.#next.set(event.previousExecutionId, id)
        if (event.requestId !== undefined) this.#requests.set(event.requestId, id)
        if (event.rootId === id) this.#calls.set(id, [])
      } else if (event.type === 'execution.completed') this.#active.delete(id)
      else if (event.type === 'execution.stepped') for (const call of event.calls) {
        this.#owners.set(call.id, { id, revision: sequence + 1 })
        this.#calls.get(this.view(id).rootId)!.push(call.id)
      }
      // Root input identifies retained work; descendant activity updates the
      // same chain. Rebuilt on replay, never a second persisted lifecycle.
      const root = this.view(id).rootId, first = this.first(root)
      const previous = this.#activity.get(first)
      this.#activity.set(first, Object.freeze({
        startedAt: previous?.startedAt ?? event.at,
        updatedAt: Math.max(previous?.updatedAt ?? event.at, event.at), revision: sequence + 1,
        input: previous?.input ?? (event.type === 'execution.started' && id === root ? event.input
          : event.type === 'port.message' && event.portId === root && event.message.direction === 'input' ? event.message.content : null),
      }))
    }
  }

  async at(id: string, revision: number): Promise<ExecutionView> {
    if (!Number.isSafeInteger(revision) || revision <= this.#history.generation || revision > this.#history.revision) throw new Error('Invalid history revision')
    let execution: Execution | undefined
    for (const sequence of this.#sequences.get(id) ?? []) {
      if (sequence >= revision) break
      const exists = (ref: string): void => {
        if (!this.#history.has(ref, sequence + 1)) throw new Error('Historical event references a later value')
      }
      const read = async (ref: string): Promise<Json> => { exists(ref); return this.#history.value(ref) }
      for (const value of this.#history.at(sequence).events) {
        if (!value || typeof value !== 'object' || !('executionId' in value) || value.executionId !== id) continue
        const event = await readEvent(value, read)
        if (event.type === 'execution.started') execution = new Execution(event, true)
        else await execution?.apply(event, read, exists)
      }
    }
    if (!execution) throw new Error('Execution did not exist at this revision')
    execution.seal()
    return execution.view
  }

  // Ordered accepted facts for one execution. The cursor counts that
  // execution's commits, independently of unrelated machine activity.
  async events(id: string, options: Readonly<{signal: AbortSignal; after?: number; limit?: number}>) {
    this.view(id)
    const sequences = this.#sequences.get(id)!, size = sequences.length
    const after = options.after ?? 0, limit = options.limit ?? 64
    this.#page(after, limit, size)
    const selected = sequences.slice(after, after + limit), events: Event[] = []
    options.signal.throwIfAborted()
    for (const sequence of selected) {
      options.signal.throwIfAborted()
      const read = (ref: string) => {
        if (!this.#history.has(ref, sequence + 1)) throw new Error('Historical event references a later value')
        return this.#history.value(ref)
      }
      for (const value of this.#history.at(sequence).events) {
        if (value && typeof value === 'object' && 'executionId' in value && value.executionId === id) {
          events.push(await readEvent(value, read))
        }
      }
    }
    options.signal.throwIfAborted()
    const cursor = after + selected.length
    return immutable({events, cursor, more: cursor < size})
  }

  async observe(id: string, options: Readonly<{ signal: AbortSignal; wait?: number; after?: number; limit?: number;
    details?: boolean | Readonly<{exclude: readonly string[]}> }>) {
    const wait = options.wait ?? 0
    if (!Number.isSafeInteger(wait) || wait < 0 || wait > 30000) throw new Error('Invalid observation wait')
    let execution = this.view(id)
    const calls = () => {
      const all = this.#calls.get(execution.rootId) ?? []
      if (execution.parentCallId === null) return all
      return all.filter(callId => {
        let owner = this.view(this.owner(callId)!)
        while (owner.id !== id && owner.parentCallId) owner = this.view(this.owner(owner.parentCallId)!)
        return owner.id === id
      })
    }
    const readCall = (callId: string) => {
      const executionId = this.owner(callId)!
      return { executionId, call: this.view(executionId).calls.find(call => call.id === callId)! }
    }
    // An observing Tool must not retain the slot needed by queued work. Only
    // already dispatched IO can make progress while this observer waits.
    for (let elapsed = 0; elapsed < wait && !execution.outcome && !execution.waitingInput; elapsed += 50) {
      options.signal.throwIfAborted()
      let running = false, queued = false
      for (const callId of calls()) {
        const { call } = readCall(callId)
        if (call.dispatched && call.outcome === null) running = true
        if (!call.childId && !call.dispatched && call.outcome === null) { queued = true; break }
      }
      if (!running || queued) break
      await this.#clock.wait(Math.min(50, wait - elapsed), options.signal)
      execution = this.view(id)
    }
    options.signal.throwIfAborted()
    const observed = calls(), size = observed.length, after = options.after ?? 0, limit = options.limit ?? 128
    this.#page(after, limit, size)
    const selected = observed.slice(after, after + limit).map(readCall), cursor = after + selected.length
    const detailed = (name: string) => options.details === true || typeof options.details === 'object' && !options.details.exclude.includes(name)
    const output = execution.ports[id]?.records.findLast(record => record.direction === 'output' && record.kind === 'message')
    return immutable({ executionId: id, entry: execution.target.definition.name,
      ...(execution.position ? {position: {target: execution.position.target, input: execution.position.input, offset: execution.position.offset}} : {}),
      ...(execution.input === null ? {} : { input: await this.#history.value(execution.input) }),
      status: executionStatus(execution), outcome: execution.outcome, waitingInput: execution.waitingInput, cursor, more: cursor < size,
      calls: await Promise.all(selected.map(async ({ executionId, call }) => {
        const progress = this.view(executionId).ports[call.id]?.records.findLast(record => record.direction === 'output' && record.kind === 'progress')
        return ({
        executionId, parentCallId: this.view(executionId).parentCallId, id: call.id, name: call.target?.definition.name ?? null,
        kind: call.target?.kind ?? null, childId: call.childId,
        ...(call.recoveries ? {recoveries: call.recoveries} : {}),
        status: call.outcome?.status ?? (call.dispatched || call.childId ? 'running' : 'pending'),
        ...((detailed(call.target?.definition.name ?? '') || call.target?.kind === 'step') && call.args !== null ? { args: await this.#history.value(call.args) } : {}),
        ...(call.outcome && (detailed(call.target?.definition.name ?? '') || call.target?.kind === 'step' || call.outcome.status !== 'completed') ? { outcome: call.outcome } : {}),
        ...(progress ? {progress: {sequence: progress.sequence, content: await this.#history.value(progress.content)}} : {}),
      })})),
      ...(output ? { output: await this.#history.value(output.content) } : {}) })
  }

  #page(after: number, limit: number, size: number): void {
    if (!Number.isSafeInteger(after) || after < 0 || after > size
      || !Number.isSafeInteger(limit) || limit < 1 || limit > 128) {
      throw new Error(`Invalid execution page: after must be an integer from 0 to ${size}, the number of recorded items, and limit an integer from 1 to 128; received after ${String(after)} and limit ${String(limit)}. Continue from the cursor of the previous page.`)
    }
  }
}
