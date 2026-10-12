import type { Machine } from './machine.ts'
import type { Clock } from './control/clock.ts'
import { address, immutable, type Json } from './memory/value.ts'
import { isReference, reference, type Reference } from './memory/memory.ts'
import { validateInput, type ToolDefinition } from './control/tool-definition.ts'
import {InvocationAccess, readInvocationAuthority, type InvocationAuthority, type InvocationSource} from './invocation-authority.ts'
import {Logger} from '../utils/log.ts'

export const scheduleDefinition: ToolDefinition = {
  name: "machine.schedule.create", description: 'Schedule bounded work from an installed public export. Each occurrence has a durable receipt. Overlapping work is skipped; pause stops future occurrences without cancelling accepted work. Idle waiting uses no model. A host must be running to deliver occurrences.',
  input: {type: 'object', properties: {
    name: {type: 'string', description: 'Nonempty user-facing schedule name, at most 128 characters. The returned schedule ID, not this label, identifies it for inspection or pause.'}, root: {type: 'string', description: 'Exact available prepared root exporting the scheduled routine. Copy it from preparation; a content root or filesystem path does not identify the accepted binding.'}, entry: {type: 'string', description: 'Exact public export name in that prepared root.'}, input: {description: 'Exact JSON input passed to every occurrence. It must match the selected export schema; no automatic interpolation or per-occurrence rewriting is performed.'},
    start: {type: 'integer', minimum: 0, description: 'First occurrence as Unix time in milliseconds.'},
    interval: {type: 'integer', minimum: 1000, description: 'Milliseconds between occurrences.'},
    until: {type: 'integer', minimum: 1, description: 'Exclusive end of admission, as Unix time in milliseconds.'},
    maxRuns: {type: 'integer', minimum: 1, maximum: 1000, description: 'Maximum admitted occurrences, including invocations whose later work fails. This does not guarantee successful results or replay skipped times.'}, missed: {enum: ['skip', 'latest'], description: 'skip discards due occurrences when at least one full interval has been missed; latest may admit only the latest due occurrence within its original window and deadline. Neither replays every missed occurrence. An unfinished prior invocation prevents overlapping work.'},
    limits: {type: 'object', properties: {calls: {type: 'integer', minimum: 0, maximum: 1024}, steps: {type: 'integer', minimum: 1, maximum: 3072},
      concurrency: {type: 'integer', minimum: 1, maximum: 8}, timeout: {type: 'integer', minimum: 1, maximum: 86400000, description: 'Milliseconds from the occurrence time to its execution deadline, at most one day. An occurrence is bounded work; a longer task continues from checkpoints across occurrences.'}}, required: ['calls', 'steps', 'concurrency', 'timeout'], additionalProperties: false},
  }, required: ['name', 'root', 'entry', 'start', 'interval', 'until', 'maxRuns', 'missed', 'limits'], additionalProperties: false}, output: {type: 'object'},
}
export type ScheduleConfiguration = Readonly<{
  name: string; root: string; entry: string; input?: Json
  start: number; interval: number; until: number; maxRuns: number; missed: 'skip' | 'latest'
  limits: {calls: number; steps: number; concurrency: number; timeout: number}
}>
type Schedule = Readonly<{
  id: string; configuration: Omit<ScheduleConfiguration, 'root'> & {root: Reference}; next: number; runs: number; skipped: number
  status: 'active' | 'paused' | 'completed' | 'failed'; reason?: string
  pending?: number; executionId?: string
  authority?: InvocationAuthority
}>

// Only occurrence admission lives here. Computation, permission checks, receipts,
// outcomes and cancellation remain owned by the ordinary Machine execution path.
export class Schedules {
  readonly #log: Logger
  readonly #machine: Machine
  readonly #clock: Clock
  readonly #access: InvocationAccess
  readonly #lifetime = new AbortController()
  #items: readonly Schedule[] = []
  #version = 0
  #opening: Promise<void> | undefined
  #tail: Promise<unknown> = Promise.resolve()
  #queued = 0
  #loop: Promise<void> | undefined
  #fault: string | undefined

  constructor(machine: Machine, clock: Clock, log = Logger.silent()) {
    this.#log = log.scope('schedule').with({machineId: machine.id})
    if (!machine.state) throw new Error('Schedules require persistent state')
    this.#machine = machine; this.#clock = clock; this.#access = new InvocationAccess(machine)
  }

  open(): Promise<void> {
    return this.#opening ??= this.#serialize(async () => {
      const saved = await this.#machine.state!.get('machine.schedules', 'entries')
      this.#version = saved.version
      if (saved.value !== null) {
        if (!Array.isArray(saved.value) || saved.value.length > 64) throw new Error('Invalid retained schedules')
        this.#items = saved.value as readonly Schedule[]
        for (const item of this.#items) {
          if (!isReference(item.configuration.root)) throw new Error('Schedule requires an installation reference')
          if (item.authority !== undefined) readInvocationAuthority(item.authority)
          validateInput(scheduleDefinition, {...item.configuration, root: item.configuration.root.$ref})
          if (typeof item.id !== 'string' || !Number.isSafeInteger(item.next) || !Number.isSafeInteger(item.runs)
            || item.runs < 0 || !Number.isSafeInteger(item.skipped) || item.skipped < 0
            || !['active', 'paused', 'completed', 'failed'].includes(item.status)
            || item.pending !== undefined && !Number.isSafeInteger(item.pending)) throw new Error('Invalid retained schedule')
        }
        if (new Set(this.#items.map(item => item.id)).size !== this.#items.length) throw new Error('Duplicate retained schedule')
      }
    })
  }

  async create(configuration: ScheduleConfiguration, requestId: string, source: InvocationSource): Promise<Json> {
    configuration = immutable(configuration)
    source = immutable(source)
    validateInput(scheduleDefinition, configuration)
    await this.open()
    return this.#serialize(async () => {
      if (!configuration.name || configuration.name.length > 128 || !requestId || configuration.until <= configuration.start) throw new Error(`Invalid schedule name or finite window: name length=${configuration.name.length}, start=${configuration.start}, until=${configuration.until}. Use a nonempty name of at most 128 characters and an exclusive end later than start, both Unix milliseconds.`)
      const id = `schedule:${address(requestId).slice(7)}`, held = immutable({...configuration, root: reference(configuration.root)})
      const prior = this.#items.find(item => item.id === id)
      if (prior) {
        if (address(prior.configuration) !== address(held)) throw new Error('Conflicting schedule request')
        return prior
      }
      if (configuration.until <= this.#clock.now()) throw new Error('Schedule must have a future finite window')
      if (this.#items.length >= 64) throw new Error('Schedule capacity reached')
      const installation = this.#machine.installations.find(item => item.root === configuration.root)
      if (!installation?.available || !installation.installation.exports.some(item => item.name === configuration.entry)) throw new Error(`Schedule export is unavailable: root=${configuration.root}, entry=${configuration.entry}. Choose an available prepared root and an exact public export from its inspection; scheduling does not build or prepare missing content.`)
      const authority = await this.#access.authorize(configuration.root, configuration.entry, source)
      return this.#save({id, configuration: held, authority, next: held.start, runs: 0, skipped: 0, status: 'active'})
    })
  }

  async authorize(id: string, source: InvocationSource): Promise<Json> {
    source = immutable(source)
    await this.open()
    return this.#serialize(async () => {
      const item = this.#items.find(item => item.id === id)
      if (!item) throw new Error('Unknown schedule')
      const authority = await this.#access.authorize(item.configuration.root.$ref, item.configuration.entry, source)
      // Reauthorization changes only future admission. A pending original claim
      // still resolves its existing receipt before any new invocation.
      const {reason: _, ...retained} = item
      return this.#save({...retained, authority, status: item.status === 'failed' ? 'active' : item.status})
    })
  }

  async pause(id: string): Promise<Json> {
    await this.open()
    return this.#serialize(async () => {
      const item = this.#items.find(item => item.id === id)
      if (!item) throw new Error('Unknown schedule')
      // Resolve an already claimed occurrence before pausing future work. A lost
      // start acknowledgement is never silently discarded or given a new ID.
      const settled = item.pending === undefined ? item : await this.#dispatch(item)
      return this.#save({...settled, status: 'paused'})
    })
  }

  async read(): Promise<Json> {
    await this.open()
    return {items: this.#items, ...(this.#fault ? {error: this.#fault} : {})}
  }

  async tick(): Promise<void> {
    await this.open()
    await this.#serialize(async () => {
      for (let item of this.#items) {
        if (item.status !== 'active') continue
        if (item.pending !== undefined) { await this.#dispatch(item); continue }
        const config = item.configuration, now = this.#clock.now()
        if (item.runs >= config.maxRuns || item.next >= config.until || now >= config.until) {
          await this.#save({...item, status: 'completed'}); continue
        }
        if (item.next > now) continue
        const missed = Math.floor((now - item.next) / config.interval)
        const at = item.next + missed * config.interval
        if (item.executionId && !this.#machine.inspect(item.executionId).outcome || missed > 0 && config.missed === 'skip') {
          await this.#save({...item, next: at + config.interval, skipped: item.skipped + missed + 1}); continue
        }
        item = await this.#save({...item, pending: at, next: at + config.interval, skipped: item.skipped + missed})
        await this.#dispatch(item)
      }
    })
  }

  async run(): Promise<void> {
    await this.open()
    this.#loop ??= (async () => {
      while (!this.#lifetime.signal.aborted) {
        await this.tick()
        await this.#clock.wait(250, this.#lifetime.signal)
      }
    })().catch(error => { if (!this.#lifetime.signal.aborted) this.#fault = error instanceof Error ? error.message : 'Schedule admission failed' })
  }

  async close(): Promise<void> {
    this.#lifetime.abort()
    await this.#loop
    await this.#tail.catch(() => {})
  }

  async #dispatch(item: Schedule): Promise<Schedule> {
    const config = item.configuration, at = item.pending!
    const requestId = `schedule:${address([item.id, at]).slice(7)}`
    const {timeout, ...limits} = config.limits
    try {
      // Existing receipts are read before inspecting replacement bindings or the
      // current time; accepted work survives expiry and resource changes.
      const receipt = this.#machine.queries.request(requestId)
      if (!receipt && (this.#clock.now() >= config.until || this.#clock.now() >= at + timeout)) {
        const {pending: _, ...settled} = item
        return this.#save({...settled, skipped: item.skipped + 1})
      }
      if (!receipt) await this.#access.verify(config.root.$ref, config.entry, item.authority)
      const executionId = receipt ?? await this.#machine.invoke(config.root.$ref, config.entry, config.input,
        {...limits, deadline: at + timeout}, requestId)
      const {pending: _, ...settled} = item
      return await this.#save({...settled, runs: item.runs + 1, executionId})
    } catch (error) {
      if (!this.#machine.available) throw error
      return this.#save({...item, status: 'failed', reason: error instanceof Error ? error.message : 'Occurrence admission failed'})
    }
  }

  async #save(item: Schedule): Promise<Schedule> {
    const items = [...this.#items.filter(prior => prior.id !== item.id), immutable(item)]
    const saved = await this.#machine.state!.set('machine.schedules', 'entries', this.#version, items)
    this.#version = saved.version; this.#items = items
    this.#log.emit(item.status === 'failed' ? 'warn' : 'info', 'schedule.updated', {targetId: item.id,
      outcome: item.status, count: item.runs, dropped: item.skipped, executionId: item.executionId, revision: this.#version})
    return item
  }

  #serialize<T>(operation: () => Promise<T>): Promise<T> {
    if (this.#lifetime.signal.aborted || this.#fault || this.#queued >= 64) return Promise.reject(new Error('Schedule admission is unavailable'))
    this.#queued++
    const result = this.#tail.then(operation)
    this.#tail = result.finally(() => { this.#queued-- }).catch(() => {})
    return result
  }
}
