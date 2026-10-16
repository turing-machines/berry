import type {Machine} from './machine.ts'
import type {Clock} from './control/clock.ts'
import {validateLimits, type Limits} from './control/limits.ts'
import {address, immutable, type Json} from './memory/value.ts'
import {reference} from './memory/memory.ts'
import type {MessageSource} from './ports/port.ts'
import {validateSchema, validateValue, type Schema} from './control/tool-definition.ts'
import {executionStatus} from './control/execution.ts'

export type ObservationRequest = Readonly<{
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
  status: 'active' | 'blocked' | 'completed' | 'cancelled' | 'expired' | 'exhausted'
  error?: string
}>
const namespace = 'machine.observations'

// Durable positions over existing execution ports, not another event journal.
// A registration returns immediately; delivery never holds a Control call slot.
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
      const target = this.#machine.inspect(held.execution), recipient = this.#machine.inspect(held.recipient)
      if (recipient.previousExecutionId || !recipient.target.port?.input) throw new Error('Observation recipient must be an initial execution with an input port')
      if (!Number.isSafeInteger(held.messages) || held.messages < 1 || held.messages > 128
        || !Number.isSafeInteger(held.after) || held.after < 0 || held.after > (target.ports[target.id]?.records.length ?? 0)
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
      const request = entry.request, view = this.#machine.inspect(request.execution)
      // A stopped instance is never restarted, and finished child work has no
      // continuation: either recipient can no longer take a notice.
      const recipient = this.#machine.inspect(this.#machine.queries.latest(request.recipient))
      if (recipient.outcome && (recipient.parentCallId !== null || recipient.outcome.status === 'cancelled' || recipient.outcome.status === 'deadline')) {
        await this.#save({...entry, status: 'cancelled', error: 'Recipient was stopped; observation cannot restart it'})
        continue
      }
      const records = view.ports[view.id]?.records ?? []
      for (;;) {
        const frozen = request.settled && entry.pending !== undefined
        const ready = frozen || !request.settled || executionStatus(view) !== 'running'
        let record = frozen ? records[entry.pending! - 1] : request.output && ready ? records[entry.cursor] : undefined
        let latest: typeof record
        while (!frozen && record) {
          let selected = record.direction === 'output' && record.kind === 'message'
          if (selected && request.filter) {
            const value = await this.#machine.value(record.content)
            try { validateValue(value, request.filter) } catch { selected = false }
          }
          if (selected && !request.settled) break
          if (selected) latest = record
          entry = {...entry, cursor: record.sequence}
          record = records[entry.cursor]
        }
        if (request.settled && !frozen) {
          record = latest
          // Freeze this exact selected output before delivery. A blocked queue
          // or lost acknowledgment cannot replace it with a later idle reply.
          if (record) {
            entry = {...entry, cursor: record.sequence - 1, pending: record.sequence}
            await this.#save(entry)
          }
        }
        const terminal = !record && view.outcome
        const key = record ? String(record.sequence) : 'completed'
        const content: Json | undefined = record
          ? {type: 'execution.output', execution: view.id, sequence: record.sequence, value: reference(record.content)}
          : terminal ? {type: 'execution.completed', execution: view.id, status: terminal.status, value: terminal.value} : undefined
        if (content === undefined) {
          if (this.#clock.now() >= request.limits.deadline) entry = {...entry, status: 'expired'}
          break
        }
        try {
          // The same ID/content finds an accepted input even after the cursor
          // commit was lost, after continuation, or after the deadline elapsed.
          const notice = {id: `${entry.id}:${key}`, source: request.source, correlation: entry.id, content}
          await (recipient.parentCallId === null ? this.#machine.sendInstance(request.recipient, notice, request.limits)
            : this.#machine.send(request.recipient, notice))
        } catch (error) {
          if (!this.#machine.available) throw error
          entry = {...entry, status: this.#clock.now() >= request.limits.deadline ? 'expired' : 'blocked',
            error: error instanceof Error ? error.message : 'Observation delivery failed'}
          break
        }
        entry = {id: entry.id, request, cursor: record?.sequence ?? entry.cursor, delivered: entry.delivered + 1,
          status: terminal ? 'completed' : entry.delivered + 1 >= request.messages ? 'exhausted' : 'active'}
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
