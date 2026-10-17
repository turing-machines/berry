import type {Machine} from './machine.ts'
import type {Clock} from './control/clock.ts'
import {validateLimits, type Limits} from './control/limits.ts'
import {address, immutable, type Json} from './memory/value.ts'
import type {MessageSource} from './ports/port.ts'
import {validateSchema, validateValue, type Schema} from './control/tool-definition.ts'
import {executionStatus} from './control/execution.ts'

export type ObservationRequest = Readonly<{
  // The observed thread, named by its first execution.
  execution: string
  recipient: string
  source: MessageSource
  limits: Limits
  after: number
  output: boolean
  messages: number
  filter?: Schema
  settled?: boolean
}>
type Registration = Readonly<{
  id: string
  request: ObservationRequest
  cursor: number
  delivered: number
  pending?: number
  ended?: string
  status: 'active' | 'blocked' | 'completed' | 'cancelled' | 'expired' | 'exhausted'
  error?: string
}>
const namespace = 'machine.observations'

// Durable positions in a thread's messages across its continuations, not
// another event journal. A registration returns immediately; delivery never
// holds a Control call slot.
export class Observations {
  readonly #machine: Machine
  readonly #clock: Clock
  #tail: Promise<unknown> = Promise.resolve()
  #unwatch: (() => void) | undefined
  #timer: AbortController | undefined
  #opened = false
  #requested = false
  #draining = false
  #failure: Error | undefined
  readonly #active = new Set<string>()
  #indexed = false

  constructor(machine: Machine, clock: Clock) {
    if (!machine.state) throw new Error('Observations require retained State')
    this.#machine = machine
    this.#clock = clock
  }

  async open(): Promise<void> {
    if (this.#opened) return
    this.#failure = undefined
    this.#opened = true
    this.#unwatch = this.#machine.watch(error => {
      if (error) { this.#failure = error; this.#stop(); return }
      this.#wake()
    })
    await this.#serial(() => this.#reconcile())
  }

  async close(): Promise<void> {
    this.#stop()
    await this.#tail
  }

  #stop(): void {
    this.#opened = false
    this.#unwatch?.()
    this.#timer?.abort()
    this.#unwatch = undefined
    this.#timer = undefined
  }

  register(callId: string, request: ObservationRequest): Promise<Registration> {
    const held = immutable(request), id = `observe:${address(callId).slice(7)}`
    return this.#serial(async () => {
      await this.#index()
      const prior = await this.#machine.state!.get(namespace, id)
      if (prior.value !== null) {
        const entry = prior.value as Registration
        if (address(entry.request) !== address(held)) throw new Error('Conflicting observation identity')
        return entry
      }
      if (this.#failure) throw this.#failure
      validateLimits(held.limits, this.#clock.now())
      if (held.filter !== undefined) {
        if (!held.output) throw new Error('An observation filter requires output delivery')
        validateSchema(held.filter)
      }
      if (held.settled !== undefined && (typeof held.settled !== 'boolean' || !held.output))
        throw new Error('Settled observation requires output delivery')
      if (this.#machine.queries.thread(held.execution) !== held.execution) throw new Error('Observation target must be a thread')
      const target = this.#machine.inspect(this.#machine.queries.latest(held.execution)), recipient = this.#machine.inspect(held.recipient)
      if (recipient.previousExecutionId || !recipient.target.port?.input) throw new Error('Observation recipient must be a thread or call with an input port')
      if (!Number.isSafeInteger(held.messages) || held.messages < 1 || held.messages > 128
        || !Number.isSafeInteger(held.after) || held.after < 0 || held.after > this.#machine.queries.messageReferences(held.execution, 0, undefined, 1).total
        || typeof held.output !== 'boolean' || held.output && !target.target.port?.output) throw new Error('Invalid observation range')
      if (this.#active.size >= 64) throw new Error('Observation capacity exceeded')
      const entry: Registration = {id, request: held, cursor: held.after, delivered: 0, status: 'active'}
      await this.#machine.state!.set(namespace, id, 0, entry)
      this.#active.add(id)
      this.#wake()
      return entry
    })
  }

  cancel(id: string, recipient: string): Promise<Registration> {
    return this.#serial(async () => {
      const current = await this.#machine.state!.get(namespace, id), entry = current.value as Registration | null
      if (!entry || entry.request.recipient !== recipient) throw new Error('Observation is outside the recipient grant')
      if (!['active', 'blocked'].includes(entry.status)) return entry
      const next: Registration = {...entry, status: 'cancelled'}
      await this.#machine.state!.set(namespace, id, current.version, next)
      this.#active.delete(id)
      return next
    })
  }

  async list(recipient?: string): Promise<readonly Registration[]> {
    const entries: Registration[] = []
    let after = ''
    for (;;) {
      const keys = this.#machine.state!.keys(namespace, '', after, 128)
      for (const key of keys) {
        const entry = (await this.#machine.state!.get(namespace, key)).value as Registration
        if (!recipient || entry.request.recipient === recipient) entries.push(entry)
      }
      if (keys.length < 128) return entries
      after = keys.at(-1)!
    }
  }

  get failure(): string | null { return this.#failure?.message ?? null }

  #serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(work)
    this.#tail = result.catch(() => {})
    return result
  }

  #wake(): void {
    this.#requested = true
    if (!this.#opened || this.#draining || this.#failure) return
    this.#draining = true
    void this.#serial(async () => {
      try {
        while (this.#opened && this.#requested) {
          this.#requested = false
          await this.#reconcile()
        }
      } catch (error) { this.#failure = error instanceof Error ? error : new Error(String(error)) }
      finally { this.#draining = false }
    })
  }

  async #reconcile(): Promise<void> {
    await this.#index()
    this.#timer?.abort()
    let deadline = Infinity
    for (const id of [...this.#active]) {
      const item = (await this.#machine.state!.get(namespace, id)).value as Registration
      let entry = item
      let request = entry.request
      const machine = this.#machine, thread = machine.queries.thread(request.execution)
      let recipient = machine.inspect(machine.queries.latest(request.recipient))
      // A closed thread takes no notice. What a spawned thread observed goes to
      // its session's primary thread instead, as an orphan's parent is replaced.
      if (recipient.closed) {
        const primary = machine.queries.session(request.recipient)
        if (primary !== request.recipient && !machine.inspect(machine.queries.latest(primary)).closed) {
          request = {...request, recipient: primary}
          entry = {...entry, request}
          recipient = machine.inspect(machine.queries.latest(primary))
        }
      }
      // Finished child work has no continuation, and a closed session no thread.
      if (recipient.closed || recipient.parentCallId !== null && recipient.outcome) {
        await this.#save({...entry, status: 'cancelled', error: 'Recipient was closed; observation cannot restart it'})
        continue
      }
      const at = (position: number) => machine.queries.messageReferences(thread, position, undefined, 1).records[0]
      for (;;) {
        const view = machine.inspect(machine.queries.latest(thread))
        const frozen = request.settled && entry.pending !== undefined
        const ready = frozen || !request.settled || executionStatus(view) !== 'running'
        let item = frozen ? at(entry.pending!) : request.output && ready ? at(entry.cursor) : undefined
        let latest: typeof item
        while (!frozen && item) {
          let selected = item.record.direction === 'output' && item.record.kind === 'message'
          if (selected && request.filter) {
            const value = await machine.value(item.record.content)
            try { validateValue(value, request.filter) } catch { selected = false }
          }
          if (selected && !request.settled) break
          if (selected) latest = item
          entry = {...entry, cursor: item.position + 1}
          item = at(entry.cursor)
        }
        if (request.settled && !frozen) {
          item = latest
          // Freeze this exact selected output before delivery. A blocked queue
          // or lost acknowledgment cannot replace it with a later idle reply.
          if (item) {
            entry = {...entry, cursor: item.position, pending: item.position}
            await this.#save(entry)
          }
        }
        // Each ended segment is reported once. The observation ends with the
        // thread: closed, or with no continuation to take further input.
        const ended = !item && view.outcome && entry.ended !== view.id ? view.outcome : undefined
        const final = !!ended && (view.closed === true || !machine.hasTarget(view.target) || !machine.canResume(view.id))
        const key = item ? String(item.position) : `completed:${view.id}`
        // A notice carries what was observed, so that its recipient reads the
        // answer itself rather than a pointer to it.
        const content: Json | undefined = item
          ? {type: 'thread.output', thread, execution: item.executionId, sequence: item.record.sequence, value: await machine.value(item.record.content)}
          : ended ? {type: 'thread.completed', thread, execution: view.id, status: ended.status, value: (await machine.outcome(ended)).content} : undefined
        if (content === undefined) {
          if (this.#clock.now() >= request.limits.deadline) entry = {...entry, status: 'expired'}
          break
        }
        try {
          // The same ID/content finds an accepted input even after the cursor
          // commit was lost, after continuation, or after the deadline elapsed.
          const notice = {id: `${entry.id}:${key}`, source: request.source, correlation: entry.id, content}
          await (recipient.parentCallId === null ? machine.sendThread(request.recipient, notice, request.limits)
            : machine.send(request.recipient, notice))
        } catch (error) {
          if (!machine.available) throw error
          entry = {...entry, status: this.#clock.now() >= request.limits.deadline ? 'expired' : 'blocked',
            error: error instanceof Error ? error.message : 'Observation delivery failed'}
          break
        }
        entry = {id: entry.id, request, cursor: item ? item.position + 1 : entry.cursor, delivered: entry.delivered + 1,
          ...(ended ? {ended: view.id} : entry.ended === undefined ? {} : {ended: entry.ended}),
          status: final ? 'completed' : entry.delivered + 1 >= request.messages ? 'exhausted' : 'active'}
        // Acknowledge each delivery before inspecting another source record.
        await this.#save(entry)
        if (entry.status !== 'active') break
      }
      await this.#save(entry)
      if (['active', 'blocked'].includes(entry.status)) deadline = Math.min(deadline, request.limits.deadline)
    }
    if (this.#opened && deadline !== Infinity) {
      const timer = this.#timer = new AbortController()
      void this.#clock.wait(Math.max(1, deadline - this.#clock.now()), timer.signal).then(() => this.#wake(), error => {
        if (!timer.signal.aborted) this.#failure = error instanceof Error ? error : new Error(String(error))
      })
    }
  }

  async #save(entry: Registration): Promise<void> {
    const current = await this.#machine.state!.get(namespace, entry.id)
    if (address(current.value) !== address(entry)) await this.#machine.state!.set(namespace, entry.id, current.version, entry)
    if (!['active', 'blocked'].includes(entry.status)) this.#active.delete(entry.id)
  }

  async #index(): Promise<void> {
    if (this.#indexed) return
    for (const entry of await this.list()) if (['active', 'blocked'].includes(entry.status)) this.#active.add(entry.id)
    this.#indexed = true
  }
}
