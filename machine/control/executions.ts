import { History } from '../history/history.ts'
import { immutable, type Json } from '../memory/value.ts'
import {readOutcome} from './call.ts'
import type {PortRecord} from '../ports/port.ts'
import { Execution, executionStatus, type ExecutionView } from './execution.ts'
import { readEvent, type Event } from './events.ts'
import { until, type Clock } from './clock.ts'

export type ExecutionQuery = Readonly<{ rootId?: string; target?: string; roots?: boolean; active?: boolean; reverse?: boolean; after?: number; limit?: number }>
type Activity = Readonly<{ startedAt: number; updatedAt: number; revision: number; input: string | null }>

// Every index of the projection, in one place: a checkpoint carries all of it,
// so an index added here is checkpointed without being named twice.
function indexes() {
  return {
    executions: new Map<string, Execution>(),
    ids: [] as string[],
    roots: [] as string[],
    active: new Set<string>(),
    trees: new Map<string, string[]>(),
    targets: new Map<string, string[]>(),
    requests: new Map<string, string>(),
    next: new Map<string, string>(),
    latest: new Map<string, string>(),
    first: new Map<string, string>(),
    // Each thread's session, and each session's threads with its primary first.
    sessions: new Map<string, string>(),
    threads: new Map<string, string[]>(),
    owners: new Map<string, Readonly<{ id: string; revision: number }>>(),
    calls: new Map<string, string[]>(),
    sequences: new Map<string, number[]>(),
    activity: new Map<string, Activity>(),
    portTimes: new Map<string, number[]>(),
    messages: new Map<string, ThreadMessage[]>(),
    messageStarts: new Map<string, number[]>(),
  }
}
type Indexes = ReturnType<typeof indexes>
type ThreadMessage = {executionId: string; at: number; record: PortRecord}

// A thread's messages are its executions' own port records. A checkpoint names
// them as runs of [executionId, first sequence, count] instead of copying them.
function runs(items: readonly ThreadMessage[]): [string, number, number][] {
  const runs: [string, number, number][] = []
  for (const {executionId, record} of items) {
    const last = runs.at(-1)
    if (last?.[0] === executionId && last[1] + last[2] === record.sequence) last[2]++
    else runs.push([executionId, record.sequence, 1])
  }
  return runs
}

// Disposable indexes over accepted events. Control publishes only after the
// journal acknowledges the complete transition; queries never admit work.
export class Executions {
  readonly #history: History
  readonly #clock: Clock
  #index = indexes()

  readonly #changed: (signal: AbortSignal) => Promise<void>
  constructor(history: History, clock: Clock, changed: (signal: AbortSignal) => Promise<void>) {
    this.#history = history; this.#clock = clock; this.#changed = changed
  }
  // The projection as JSON: a checkpoint of the fold at a revision.
  snapshot(): Json {
    return Object.fromEntries(Object.entries(this.#index).map(([name, index]) => [name, name === 'executions'
      ? [...this.#index.executions.values()].map(execution => execution.view)
      : name === 'messages' ? [...this.#index.messages].map(([thread, items]) => [thread, runs(items)])
      : index instanceof Map || index instanceof Set ? [...index] : index])) as Json
  }
  // Only an empty projection takes a checkpoint; History replays after it.
  // The checkpoint is owned frozen JSON, so its views need no second walk.
  restore(snapshot: Json): void {
    if (this.#index.ids.length) throw new Error('Only an empty projection restores a checkpoint')
    const saved = snapshot as Readonly<Record<string, readonly Json[]>>, owned = (value: Json) => Array.isArray(value) ? [...value] : value
    const index = Object.fromEntries(Object.entries(indexes()).map(([name, index]) => [name, name === 'executions'
      ? new Map(saved[name]!.map(view => [(view as unknown as ExecutionView).id, new Execution(view as unknown as ExecutionView)]))
      : name === 'messages' ? index
      : index instanceof Map ? new Map(saved[name]!.map(entry => [(entry as readonly Json[])[0], owned((entry as readonly Json[])[1]!)]))
      : index instanceof Set ? new Set(saved[name]) : [...saved[name]!]])) as unknown as Indexes
    for (const [thread, runs] of saved.messages as readonly (readonly [string, readonly (readonly [string, number, number])[]])[]) {
      index.messages.set(thread, runs.flatMap(([executionId, first, count]) => {
        const records = index.executions.get(executionId)?.view.ports[executionId]?.records.slice(first - 1, first - 1 + count)
        const times = index.portTimes.get(executionId)?.slice(first - 1, first - 1 + count)
        if (records?.length !== count || times?.length !== count) throw new Error('Checkpoint names an unknown port record')
        return records.map((record, offset) => ({executionId, at: times[offset]!, record}))
      }))
    }
    this.#index = index
  }
  get(id: string): Execution | undefined { return this.#index.executions.get(id) }
  has(id: string): boolean { return this.#index.executions.has(id) }
  owner(callId: string): string | undefined { return this.#index.owners.get(callId)?.id }
  atCall(callId: string): Promise<ExecutionView> {
    const owner = this.#index.owners.get(callId)
    if (!owner) throw new Error('Unknown call')
    return this.at(owner.id, owner.revision)
  }
  request(requestId: string): string | undefined { return this.#index.requests.get(requestId) }
  next(id: string): string | undefined { return this.#index.next.get(id) }
  first(id: string): string { this.view(id); return this.#index.first.get(id)! }
  latest(id: string): string { return this.#index.latest.get(this.first(id))! }
  // The thread an execution runs in: its root's continuation chain.
  thread(id: string): string { return this.first(this.view(id).rootId) }
  session(id: string): string { return this.#index.sessions.get(this.thread(id))! }
  // Every call made in a thread, across its continuations.
  threadCalls(thread: string): readonly string[] {
    const all: string[] = []
    for (let segment: string | undefined = thread; segment !== undefined; segment = this.next(segment)) all.push(...this.#index.calls.get(segment) ?? [])
    return all
  }
  threads(session: string): readonly string[] {
    if (this.session(session) !== session) throw new Error('Unknown session')
    return this.#index.threads.get(session)!
  }
  // Active executions in admission order; requeue moves one to the end.
  get active(): ReadonlySet<string> { return this.#index.active }
  requeue(id: string): void { if (this.#index.active.delete(id)) this.#index.active.add(id) }
  activity(id: string): Activity { return this.#index.activity.get(this.first(id))! }
  portTime(id: string, sequence: number): number {
    const at = this.#index.portTimes.get(id)?.[sequence - 1]
    if (at === undefined) throw new Error('Port observation is unavailable')
    return at
  }

  inputReceipt(id: string, messageId: string) {
    const item = this.#index.messages.get(this.first(id))?.find(item => item.record.direction === 'input' && item.record.id === messageId)
    return item ? {executionId: item.executionId, sequence: item.record.sequence, content: item.record.content} : null
  }

  // Two retained references, irrespective of conversation length. The existing
  // journal index owns ordering across continuations; readers choose previews.
  recentMessages(id: string) {
    const items = this.#index.messages.get(this.first(id)) ?? []
    const accepted = new Set<string>()
    for (let current: string | undefined = id; current !== undefined; current = this.view(current).previousExecutionId) accepted.add(current)
    const input = items.findLastIndex(item => accepted.has(item.executionId) && item.record.direction === 'input')
    const output = items.findLastIndex(item => accepted.has(item.executionId) && item.record.direction === 'output' && item.record.kind === 'message')
    return immutable([input, output].filter(index => index >= 0).sort((a, b) => a - b).map(index => items[index]!))
  }

  // The same append-stable conversation index supplies bounded source handles.
  // No content is materialized and no caller authority is inferred here.
  messageReferences(id: string, after = 0, until?: number, limit = 16) {
    if (this.first(id) !== id) throw new Error('History requires an initial execution')
    const items = this.#index.messages.get(id) ?? [], end = until ?? items.length
    if (![after, end, limit].every(Number.isSafeInteger) || after < 0 || after > end || end > items.length || limit < 1 || limit > 32)
      throw new Error('Invalid conversation source window')
    const cursor = Math.min(end, after + limit)
    return immutable({thread: id, after, until: end, total: items.length,
      records: items.slice(after, cursor).map((item, index) => ({...item, position: after + index})),
      cursor, more: cursor < end})
  }

  // Append-stable positions in the initial root's own port, across explicit
  // continuations. Input boundaries keep a streamed reply with its beginning;
  // they do not interpret response envelopes or decide model context.
  async messages(id: string, options: Readonly<{before?: number; after?: number; around?: number; limit?: number}> = {}) {
    if (this.first(id) !== id) throw new Error('History requires an initial execution')
    const items = this.#index.messages.get(id) ?? [], starts = this.#index.messageStarts.get(id) ?? [], total = items.length
    const {after, around} = options, before = options.before ?? total, limit = options.limit ?? 128
    if (![before, ...(after === undefined ? [] : [after]), ...(around === undefined ? [] : [around])]
      .every(value => Number.isSafeInteger(value) && value >= 0 && value <= total)
      || !Number.isSafeInteger(limit) || limit < 1 || limit > 128
      || after !== undefined && (after > before || around !== undefined) || around !== undefined && options.before !== undefined)
      throw new Error('Invalid conversation history window')
    let start: number, end: number
    if (after !== undefined) {start = after; end = before}
    else {
      // Find the first boundary after the anchor/end without walking old turns.
      let low = 0, high = starts.length
      const position = around ?? Math.max(0, before - 1)
      while (low < high) {const middle = (low + high) >>> 1; if (starts[middle]! <= position) low = middle + 1; else high = middle}
      const index = Math.max(0, low - 1)
      start = starts[Math.max(0, index - (around === undefined ? 23 : 12))] ?? 0
      end = around === undefined ? before : starts[Math.min(starts.length, index + 13)] ?? total
    }
    // Canonical sizes come from the History index: finding the window and the
    // page reads nothing, then only the page's values are read concurrently.
    const size = (position: number) => this.#history.size(items[position]!.record.content)
    if (after === undefined && end > start) {
      // A single turn may stream many records. Bound the whole visible window,
      // not just each HTTP page; an indivisible original record stays intact.
      const minimum = start, maximum = end, anchor = Math.min(end - 1, around ?? end - 1)
      let left = anchor, right = anchor + 1, count = 1, budget = size(anchor)
      const take = (position: number, maximumBytes: number) => {
        const bytes = size(position)
        if (budget + bytes > maximumBytes) return false
        budget += bytes; count++; return true
      }
      while (left > minimum && count < (around === undefined ? 512 : 256) && take(left - 1, around === undefined ? 4_194_304 : 2_097_152)) left--
      while (right < maximum && count < 512 && take(right, 4_194_304)) right++
      start = left; end = right
    }
    const partial = start > 0 && items[start]?.record.direction !== 'input' && items[start]?.executionId === items[start - 1]?.executionId
    const selected: number[] = []
    let cursor = start, bytes = 0
    while (cursor < end && selected.length < limit) {
      const bytesAt = size(cursor)
      // One original record is indivisible and retains its admitted allowance.
      if (selected.length && bytes + bytesAt > 1_048_576) break
      selected.push(cursor); bytes += bytesAt; cursor++
    }
    const contents: Json[] = new Array(selected.length)
    let next = 0
    await Promise.all(Array.from({length: Math.min(16, selected.length)}, async () => {
      while (next < selected.length) {const index = next++; contents[index] = await this.#history.value(items[selected[index]!]!.record.content)}
    }))
    const records = selected.map((position, index) => {
      const item = items[position]!
      return {...item.record, content: contents[index]!, at: item.at, executionId: item.executionId, position}
    })
    return immutable({start, end, total, partial, records, cursor, more: cursor < end})
  }
  all(): readonly ExecutionView[] { return this.#index.ids.map(id => this.view(id)) }
  view(id: string): ExecutionView {
    const execution = this.#index.executions.get(id)
    if (!execution) throw new Error(`Unknown execution: ${id}`)
    return execution.view
  }

  list(query: ExecutionQuery = {}) {
    const active = !query.reverse && query.active && query.rootId === undefined && query.target === undefined ? this.#index.active : undefined
    const ids = query.rootId !== undefined ? this.#index.trees.get(query.rootId) ?? []
      : query.target !== undefined ? this.#index.targets.get(query.target) ?? []
      : query.roots ? this.#index.roots : this.#index.ids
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
      this.#index.executions.set(id, execution)
      let sequences = this.#index.sequences.get(id)
      if (!sequences) { sequences = []; this.#index.sequences.set(id, sequences) }
      sequences.push(sequence)
    }
    for (const event of events) {
      const id = event.executionId
      if (event.type === 'execution.started') {
        this.#index.ids.push(id)
        this.#index.active.add(id)
        if (event.parentCallId === null) this.#index.roots.push(id)
        for (const [index, key] of [[this.#index.trees, event.rootId], [this.#index.targets, event.target.id]] as const) {
          let ids = index.get(key)
          if (!ids) { ids = []; index.set(key, ids) }
          ids.push(id)
        }
        const first = event.previousExecutionId === undefined ? id : this.#index.first.get(event.previousExecutionId)!
        this.#index.first.set(id, first)
        this.#index.latest.set(first, id)
        if (event.previousExecutionId !== undefined) this.#index.next.set(event.previousExecutionId, id)
        else if (event.parentCallId === null) {
          const session = event.parentThreadId === undefined ? id : this.#index.sessions.get(event.parentThreadId)!
          this.#index.sessions.set(id, session)
          let threads = this.#index.threads.get(session)
          if (!threads) { threads = []; this.#index.threads.set(session, threads) }
          threads.push(id)
        }
        if (event.requestId !== undefined) this.#index.requests.set(event.requestId, id)
        if (event.rootId === id) this.#index.calls.set(id, [])
      } else if (event.type === 'execution.completed') this.#index.active.delete(id)
      else if (event.type === 'execution.stepped') for (const call of event.calls) {
        this.#index.owners.set(call.id, { id, revision: sequence + 1 })
        this.#index.calls.get(this.view(id).rootId)!.push(call.id)
      }
      if (event.type === 'port.message') {
        let times = this.#index.portTimes.get(event.portId)
        if (!times) {times = []; this.#index.portTimes.set(event.portId, times)}
        times.push(event.at)
        if (event.portId === id) {
          const first = this.first(id)
          let items = this.#index.messages.get(first), starts = this.#index.messageStarts.get(first)
          if (!items) {items = []; starts = []; this.#index.messages.set(first, items); this.#index.messageStarts.set(first, starts)}
          if (!items.length || event.message.direction === 'input' || event.message.sequence === 1) starts!.push(items.length)
          items.push({executionId: id, at: event.at, record: event.message})
        }
      }
      // Root input identifies retained work; descendant activity updates the
      // same chain. Rebuilt on replay, never a second persisted lifecycle.
      for(let current: string|undefined=id;current!==undefined;){
        const first=this.first(current), previous=this.#index.activity.get(first)
        this.#index.activity.set(first,Object.freeze({startedAt:previous?.startedAt??event.at,
          updatedAt:Math.max(previous?.updatedAt??event.at,event.at),revision:sequence+1,
          input:previous?.input??(event.type==='execution.started' && id===current ? event.input
            : event.type==='port.message' && event.portId===current && event.message.direction==='input'?event.message.content:null)}))
        const parent: string|null=this.view(current).parentCallId
        current=parent===null?undefined:this.owner(parent)
      }
    }
  }

  async at(id: string, revision: number): Promise<ExecutionView> {
    if (!Number.isSafeInteger(revision) || revision <= this.#history.generation || revision > this.#history.revision) throw new Error('Invalid history revision')
    let execution: Execution | undefined
    const sequences = (this.#index.sequences.get(id) ?? []).filter(sequence => sequence < revision)
    const commits = await this.#history.read(sequences)
    for (const [index, sequence] of sequences.entries()) {
      const exists = (ref: string): void => {
        if (!this.#history.has(ref, sequence + 1)) throw new Error('Historical event references a later value')
      }
      const read = async (ref: string): Promise<Json> => { exists(ref); return this.#history.value(ref) }
      const size = (ref: string): number => this.#history.size(ref, sequence + 1)
      for (const value of commits[index]!.events) {
        if (!value || typeof value !== 'object' || !('executionId' in value) || value.executionId !== id) continue
        const event = await readEvent(value, read)
        if (event.type === 'execution.started') execution = new Execution(event, true)
        else await execution?.apply(event, read, exists, size)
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
    const sequences = this.#index.sequences.get(id)!, size = sequences.length
    const after = options.after ?? 0, limit = options.limit ?? 64
    this.#page(after, limit, size)
    const selected = sequences.slice(after, after + limit), events: Event[] = []
    const commits = await this.#history.read(selected)
    options.signal.throwIfAborted()
    for (const [index, sequence] of selected.entries()) {
      options.signal.throwIfAborted()
      const read = (ref: string) => {
        if (!this.#history.has(ref, sequence + 1)) throw new Error('Historical event references a later value')
        return this.#history.value(ref)
      }
      for (const value of commits[index]!.events) {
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
    details?: boolean | Readonly<{exclude: readonly string[]}>; chain?: boolean; output?: boolean; sequence?: number }>) {
    const wait = options.wait ?? 0
    if (!Number.isSafeInteger(wait) || wait < 0 || wait > 30000) throw new Error('Invalid observation wait')
    if (options.sequence !== undefined && (!Number.isSafeInteger(options.sequence) || options.sequence < 1 || options.output !== true || options.chain))
      throw new Error('An output position requires a positive sequence and explicit single-execution output observation')
    if (options.chain && (this.first(id) !== id || this.view(id).parentCallId !== null)) throw new Error('Conversation activity requires an initial root')
    let execution = this.view(options.chain ? this.latest(id) : id)
    const calls = () => {
      if (options.chain) return this.threadCalls(id)
      const all = this.#index.calls.get(execution.rootId) ?? []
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
    const expired = new AbortController()
    options.signal.addEventListener('abort', () => expired.abort(), {once: true, signal: expired.signal})
    if (wait) void until(this.#clock, this.#clock.now() + wait, expired.signal).then(() => expired.abort(), () => {})
    try {
      while (wait && !expired.signal.aborted && !execution.outcome && !execution.waitingInput) {
        let running = false, queued = false
        for (const callId of calls()) {
          const { call } = readCall(callId)
          if (call.dispatched && call.outcome === null) running = true
          if (!call.childId && !call.dispatched && call.outcome === null) { queued = true; break }
        }
        if (!running || queued) break
        await this.#changed(expired.signal)
        execution = this.view(options.chain ? this.latest(id) : id)
      }
    } finally {expired.abort()}
    options.signal.throwIfAborted()
    const observed = calls(), size = observed.length, after = options.after ?? 0, limit = options.limit ?? 128
    this.#page(after, limit, size)
    const selected = observed.slice(after, after + limit).map(readCall), cursor = after + selected.length
    const detailed = (name: string) => options.details === true || typeof options.details === 'object' && !options.details.exclude.includes(name)
    const output = execution.ports[execution.id]?.records.findLast(record => record.direction === 'output' && record.kind === 'message'
      && (options.sequence === undefined || record.sequence === options.sequence))
    if (options.sequence !== undefined && !output) throw new Error(`Output position is unavailable in this execution: execution=${id}, sequence=${options.sequence}. Copy both values from the same thread.output notice; another execution or the latest thread tip does not identify this retained output.`)
    return immutable({ executionId: id, entry: execution.target.definition.name,
      ...(execution.position ? {position: {target: execution.position.target, input: execution.position.input, offset: execution.position.offset}} : {}),
      ...(execution.input === null || options.details === false ? {} : { input: await this.#history.value(execution.input) }),
      status: executionStatus(execution), outcome: execution.outcome ? await readOutcome(execution.outcome, ref => this.#history.value(ref)) : null, waitingInput: execution.waitingInput, cursor, more: cursor < size,
      calls: await Promise.all(selected.map(async ({ executionId, call }) => {
        const progress = this.view(executionId).ports[call.id]?.records.findLast(record => record.direction === 'output' && record.kind === 'progress')
        return ({
        executionId, parentCallId: this.view(executionId).parentCallId, id: call.id, name: call.target?.definition.name ?? null,
        ...(call.target?.definition.title === undefined ? {} : {title: call.target.definition.title}),
        kind: call.target?.kind ?? null, childId: call.childId,
        ...(call.rejected ? {rejected: true as const} : {}),
        ...(call.async ? {async: true as const} : {}),
        ...(call.recoveries ? {recoveries: call.recoveries} : {}),
        ...(call.attempts ? {attempts: await Promise.all(call.attempts.map(async attempt => ({...attempt, outcome: await readOutcome(attempt.outcome, ref => this.#history.value(ref))})))} : {}),
        ...(!call.outcome && call.retry ? {retry: call.retry} : {}),
        status: call.outcome?.status ?? (call.dispatched || call.childId ? 'running' as const : 'pending' as const),
        ...((detailed(call.target?.definition.name ?? '') || options.details !== false && call.target?.kind === 'step') && call.args !== null ? { args: await this.#history.value(call.args) } : {}),
        ...(options.details !== false && call.outcome && (detailed(call.target?.definition.name ?? '') || call.target?.kind === 'step' || call.outcome.status !== 'completed') ? { outcome: await readOutcome(call.outcome, ref => this.#history.value(ref)) } : {}),
        ...(progress ? {progress: {sequence: progress.sequence, content: await this.#history.value(progress.content)}} : {}),
      })})),
      ...(output && (options.output === true || options.details !== false) ? { output: await this.#history.value(output.content), outputSequence: output.sequence } : {}) })
  }

  #page(after: number, limit: number, size: number): void {
    if (!Number.isSafeInteger(after) || after < 0 || after > size
      || !Number.isSafeInteger(limit) || limit < 1 || limit > 128) {
      throw new Error(`Invalid execution page: after must be an integer from 0 to ${size}, the number of recorded items, and limit an integer from 1 to 128; received after ${String(after)} and limit ${String(limit)}. Continue from the cursor of the previous page.`)
    }
  }
}
