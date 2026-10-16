import type { Machine } from './machine.ts'
import type { Clock } from './control/clock.ts'
import { address, immutable, type Json } from './memory/value.ts'
import { isReference, reference, type Reference } from './memory/memory.ts'
import { validateInput, type ToolDefinition } from './control/tool-definition.ts'
import {InvocationAccess, InvocationRefusal, readInvocationAuthority, type CallAuthority, type InvocationAuthority, type InvocationSource} from './invocation-authority.ts'
import {Logger} from '../utils/log.ts'
import {hasKeys, isObject} from '../utils/object.ts'
import {agentId, canAccessExecution, selectedAgentEntries} from './agents.ts'
import {retainedExports} from './installations.ts'
import {InstanceBusy} from './control/control.ts'

export const scheduleDefinition: ToolDefinition = {
  name: "machine.schedule.create", description: 'Schedule bounded work from an installed public export. Omit interval for one occurrence; supply interval for recurring work until paused or an optional bound is reached. Each occurrence has a durable receipt. Overlapping work is skipped; pause stops future occurrences without cancelling accepted work. Idle waiting uses no model. A host must be running to deliver occurrences.',
  input: {type: 'object', properties: {
    name: {type: 'string', description: 'Nonempty user-facing schedule name, at most 128 characters. The returned schedule ID, not this label, identifies it for inspection or pause.'}, root: {type: 'string', description: 'Exact available prepared root exporting the scheduled routine. Copy it from preparation; a content root or filesystem path does not identify the accepted binding.'}, entry: {type: 'string', description: 'Exact public export name in that prepared root.'}, input: {description: 'Exact JSON input passed to every occurrence. It must match the selected export schema; no automatic interpolation or per-occurrence rewriting is performed.'},
    agent: {type: 'string', description: 'Optional public agent ID from the installed-agent catalog. It must declare this exact root and entry. Occurrences retain that agent identity and respect its current grants; source selection never silently retargets existing intent.'},
    instance: {type: 'string', description: 'Optional initial instance ID. Deliver the fixed input to this instance instead of starting fresh work. It must retain this exact prepared export. Busy instances skip the occurrence; human work is never interrupted. A live instance keeps its existing finite allowance. The schedule limits apply when an ordinary supported continuation is needed.'},
    start: {type: 'integer', minimum: 0, description: 'First occurrence as Unix time in milliseconds.'},
    interval: {type: 'integer', minimum: 1000, description: 'Milliseconds between recurring occurrences. Omit for a single occurrence at start.'},
    until: {type: 'integer', minimum: 1, description: 'Optional exclusive end of admission, as Unix time in milliseconds. Omission keeps recurring intent enabled until explicitly paused; each execution still has a finite deadline.'},
    maxRuns: {type: 'integer', minimum: 1, maximum: 1000, description: 'Maximum admitted occurrences, including invocations whose later work fails. This does not guarantee successful results or replay skipped times.'}, missed: {enum: ['skip', 'latest'], description: 'skip discards due occurrences when at least one full interval has been missed; latest may admit only the latest due occurrence within its original window and deadline. Neither replays every missed occurrence. An unfinished prior invocation prevents overlapping work.'},
    limits: {type: 'object', properties: {calls: {type: 'integer', minimum: 0, maximum: 1024}, steps: {type: 'integer', minimum: 1, maximum: 3072},
      concurrency: {type: 'integer', minimum: 1, maximum: 8}, timeout: {type: 'integer', minimum: 1, maximum: 86400000, description: 'Milliseconds from the occurrence time to its execution deadline, at most one day. An occurrence is bounded work; a longer task continues from checkpoints across occurrences.'}}, required: ['calls', 'steps', 'concurrency', 'timeout'], additionalProperties: false},
  }, required: ['name', 'root', 'entry', 'start', 'missed', 'limits'], additionalProperties: false}, output: {type: 'object'},
}
export type ScheduleConfiguration = Readonly<{
  name: string; root: string; entry: string; input?: Json; agent?: string; instance?: string
  start: number; interval?: number; until?: number; maxRuns?: number; missed: 'skip' | 'latest'
  limits: {calls: number; steps: number; concurrency: number; timeout: number}
}>
type Schedule = Readonly<{
  id: string; configuration: Omit<ScheduleConfiguration, 'root'> & {root: Reference}; next: number; runs: number; skipped: number
  status: 'active' | 'paused' | 'completed' | 'failed'; reason?: string
  pending?: number; executionId?: string
  authority?: InvocationAuthority
  origin?: Json
  revision?: number
}>
type Command = Readonly<{request: string; operation: string; input: Json}>

function validateConfiguration(configuration: ScheduleConfiguration): void {
  validateInput(scheduleDefinition, configuration)
  if (!configuration.name.trim() || configuration.name.length > 128
    || ![configuration.start, configuration.interval ?? 0, configuration.until ?? 0].every(Number.isSafeInteger)
    || configuration.until !== undefined && configuration.until <= configuration.start
    || !Number.isSafeInteger((configuration.until ?? configuration.start) + configuration.limits.timeout))
    throw new InvocationRefusal('Invalid schedule: use a nonempty name of at most 128 characters and safe integer milliseconds with any exclusive end after start and a representable execution deadline')
}

function expired(item: Schedule, now: number): boolean {
  const config = item.configuration
  return config.maxRuns !== undefined && item.runs >= config.maxRuns
    || config.until !== undefined && (item.next >= config.until || now >= config.until)
    || config.interval === undefined && item.pending === undefined && item.next !== config.start
}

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
  #wake: AbortController | undefined

  constructor(machine: Machine, clock: Clock, log = Logger.silent()) {
    this.#log = log.scope('schedule').with({machineId: machine.id})
    if (!machine.state) throw new Error('Schedules require persistent state')
    this.#machine = machine; this.#clock = clock; this.#access = new InvocationAccess(machine)
  }

  get residency(): Readonly<{busy: boolean; wakeAt?: number}> {
    const now = this.#clock.now()
    const next = Math.min(...this.#items.filter(item => item.status === 'active').map(item =>
      item.pending !== undefined || expired(item, now) ? now : Math.min(item.next, item.configuration.until ?? Infinity)))
    return {busy: !!this.#queued || !!this.#fault, ...(Number.isFinite(next) ? {wakeAt: next} : {})}
  }

  open(): Promise<void> {
    return this.#opening ??= this.#serialize(async () => {
      const saved = await this.#machine.state!.get('machine.schedules', 'entries')
      this.#version = saved.version
      if (saved.value !== null) {
        if (!Array.isArray(saved.value) || saved.value.length > 64) throw new Error('Invalid retained schedules')
        for (const value of saved.value) {
          if (!isObject(value) || !hasKeys(value, ['id', 'configuration', 'next', 'runs', 'skipped', 'status'], ['reason', 'pending', 'executionId', 'authority', 'origin', 'revision'])
            || !isObject(value.configuration) || !isReference(value.configuration.root as Json)) throw new Error('Invalid retained schedule')
          const item = value as Schedule
          if (item.authority !== undefined) readInvocationAuthority(item.authority)
          validateConfiguration({...item.configuration, root: item.configuration.root.$ref})
          if (item.configuration.agent === undefined ? item.origin !== undefined
            : !isObject(item.origin) || !hasKeys(item.origin, ['preparation', 'agent', 'selection'])
              || !isReference(item.origin.preparation as Json) || address(item.origin.preparation) !== address(item.configuration.root)
              || typeof item.origin.agent !== 'string' || typeof item.origin.selection !== 'string'
              || agentId(item.origin.selection, item.origin.agent) !== item.configuration.agent) throw new Error('Invalid retained schedule agent')
          if (typeof item.id !== 'string' || !/^schedule:[a-f0-9]{64}$/.test(item.id)
            || !Number.isSafeInteger(item.next) || item.next < item.configuration.start || !Number.isSafeInteger(item.runs)
            || item.runs < 0 || !Number.isSafeInteger(item.skipped) || item.skipped < 0
            || !['active', 'paused', 'completed', 'failed'].includes(item.status)
            || item.pending !== undefined && (!Number.isSafeInteger(item.pending) || item.pending < item.configuration.start
              || item.configuration.until !== undefined && item.pending >= item.configuration.until)
            || item.executionId !== undefined && (typeof item.executionId !== 'string' || !item.executionId)
            || item.reason !== undefined && typeof item.reason !== 'string'
            || item.revision !== undefined && (!Number.isSafeInteger(item.revision) || item.revision < 1)) throw new Error('Invalid retained schedule')
        }
        this.#items = saved.value as readonly Schedule[]
        if (new Set(this.#items.map(item => item.id)).size !== this.#items.length) throw new Error('Duplicate retained schedule')
      }
    })
  }

  async create(configuration: ScheduleConfiguration, requestId: string, source: InvocationSource, signal?: AbortSignal): Promise<Json> {
    configuration = immutable(configuration)
    source = immutable(source)
    validateConfiguration(configuration)
    await this.open()
    return this.#command(requestId, 'create', configuration, async (signal, command) => {
      const id = `schedule:${address(requestId).slice(7)}`, held = immutable({...configuration, root: reference(configuration.root)})
      const prior = this.#items.find(item => item.id === id)
      if (prior) {
        if (address(prior.configuration) !== address(held)) throw new InvocationRefusal('Conflicting schedule request')
        return this.#save(prior, signal, command)
      }
      if (configuration.until !== undefined && configuration.until <= this.#clock.now()) throw new InvocationRefusal('Schedule must have a future admission window')
      if (this.#items.length >= 64) throw new InvocationRefusal('Schedule capacity reached')
      const authority = await this.#authorize(configuration, source)
      const origin = this.#origin(configuration)
      return this.#save({id, configuration: held, authority, ...(origin === undefined ? {} : {origin}), next: held.start, runs: 0, skipped: 0, status: 'active'}, signal, command)
    }, signal)
  }

  async authorize(id: string, source: InvocationSource, signal?: AbortSignal, requestId?: string): Promise<Json> {
    source = immutable(source)
    await this.open()
    return this.#command(requestId, 'authorize', {id}, async (signal, command) => {
      const item = this.#items.find(item => item.id === id)
      if (!item) throw new InvocationRefusal('Unknown schedule')
      const authority = await this.#authorize({...item.configuration, root: item.configuration.root.$ref}, source)
      // Reauthorization changes only future admission. A pending original claim
      // still resolves its existing receipt before any new invocation.
      const {reason: _, ...retained} = item
      return this.#save({...retained, authority, status: item.status === 'failed' ? 'active' : item.status}, signal, command)
    }, signal)
  }

  async pause(id: string, signal?: AbortSignal, requestId?: string): Promise<Json> {
    await this.open()
    return this.#command(requestId, 'pause', {id}, async (signal, command) => {
      const item = this.#items.find(item => item.id === id)
      if (!item) throw new InvocationRefusal('Unknown schedule')
      if (item.pending === undefined) return this.#save({...item, status: 'paused'}, signal, command)
      // A durable claim is not an accepted execution. Pause observes the original
      // receipt without dispatching; its one commit settles the claim and intent.
      return this.#save({...this.#retire(item), status: 'paused'}, signal, command)
    }, signal)
  }

  async resume(id: string, source: InvocationSource, signal?: AbortSignal, requestId?: string): Promise<Json> {
    source = immutable(source)
    await this.open()
    return this.#command(requestId, 'resume', {id}, async (signal, command) => {
      const item = this.#items.find(item => item.id === id)
      if (!item) throw new InvocationRefusal('Unknown schedule')
      if (item.status === 'active') return this.#save(item, signal, command)
      if (item.status !== 'paused') throw new InvocationRefusal('Only a paused schedule can resume; inspect failure or update completed intent explicitly')
      const settled = this.#retire(item), config = settled.configuration, now = this.#clock.now()
      const missed = config.interval && settled.next < now ? Math.ceil((now - settled.next) / config.interval) : 0
      const next = Math.min(config.until ?? Number.MAX_SAFE_INTEGER, settled.next + missed * (config.interval ?? 0))
      const candidate = {...settled, next, skipped: settled.skipped + missed}
      if (expired(candidate, now)) return this.#save({...candidate, status: 'completed'}, signal, command)
      const authority = await this.#authorize({...config, root: config.root.$ref}, source)
      const {reason: _, ...retained} = candidate
      return this.#save({...retained, authority, status: 'active'}, signal, command)
    }, signal)
  }

  async update(id: string, version: string, configuration: ScheduleConfiguration, requestId: string, source: InvocationSource, signal?: AbortSignal): Promise<Json> {
    configuration = immutable(configuration)
    source = immutable(source)
    validateConfiguration(configuration)
    if (!requestId || requestId.length > 256) throw new InvocationRefusal('Schedule update requires a bounded request identity')
    await this.open()
    return this.#command(requestId, 'update', {id, version, configuration}, async (signal, command) => {
      const item = this.#items.find(item => item.id === id)
      if (!item) throw new InvocationRefusal('Unknown schedule')
      const held = immutable({...configuration, root: reference(configuration.root)})
      if (address(item) !== version) throw new InvocationRefusal('Schedule changed; inspect its current version before updating')
      if (configuration.start <= this.#clock.now()) throw new InvocationRefusal('An updated schedule must start in the future')
      const settled = this.#retire(item)
      if (configuration.maxRuns !== undefined && configuration.maxRuns <= settled.runs) throw new InvocationRefusal('The run limit must exceed already accepted occurrences; updating never resets the count')
      const authority = await this.#authorize(configuration, source)
      const origin = this.#origin(configuration)
      const {reason: _, origin: __, ...retained} = settled
      return this.#save({...retained, configuration: held, authority, ...(origin === undefined ? {} : {origin}), next: configuration.start, revision: (item.revision ?? 0) + 1,
        status: item.status === 'paused' ? 'paused' : 'active'}, signal, command)
    }, signal)
  }

  async read(): Promise<Json> {
    await this.open()
    return {items: this.#items.map(item => ({...item, version: address(item)})), ...(this.#fault ? {error: this.#fault} : {})}
  }

  async next(input: Readonly<{id?: string; version?: string; start?: number}>, source: CallAuthority, signal?: AbortSignal): Promise<Json> {
    input = immutable(input); source = immutable(source)
    signal?.throwIfAborted()
    await this.open()
    // The call identity belongs to Control. Recover an accepted timing change
    // before considering later configuration or a subsequent user pause.
    const receipt = await this.receipt(source.call)
    if (receipt !== undefined) return receipt
    const {caller} = await this.#access.caller(source), machine = this.#machine
    const instance = machine.queries.first(caller.rootId), root = machine.inspect(caller.rootId), origin = machine.executionOrigin(root.id)
    const exports = retainedExports(machine.installations, {...root, ...(origin === undefined ? {} : {origin})})
    const candidates = this.#items.filter(item => (input.id === undefined || item.id === input.id)
      && (item.configuration.instance === instance || item.executionId !== undefined && machine.queries.first(item.executionId) === instance)
      && exports.some(entry => entry.prepared.root === item.configuration.root.$ref && entry.entry.name === item.configuration.entry))
    if (candidates.length !== 1) throw new InvocationRefusal('Choose one schedule owned by this calling instance and its exact prepared export')
    const item = candidates[0]!
    if (input.start === undefined) {
      if (input.version !== undefined) throw new InvocationRefusal('A schedule version is supplied together with a new start time')
      return {...item, version: address(item), now: this.#clock.now()}
    }
    if (!input.version) throw new InvocationRefusal('Inspect the owned schedule and supply its version before choosing a next wake')
    if (!['active', 'completed'].includes(item.status)) throw new InvocationRefusal('A calling agent cannot resume paused or failed background intent')
    // Self-directed policy can move its next wake, never increase its authority,
    // run count, expiry or per-execution limits. The ordinary edit owns the CAS
    // and durable request receipt, including a retry after acknowledgement loss.
    return this.update(item.id, input.version, {...item.configuration, root: item.configuration.root.$ref, start: input.start}, source.call, source, signal)
  }

  async tick(): Promise<void> {
    await this.open()
    await this.#serialize(async () => {
      for (let item of this.#items) {
        if (item.status !== 'active') continue
        if (item.pending !== undefined) { await this.#dispatch(item); continue }
        const config = item.configuration, now = this.#clock.now()
        if (expired(item, now)) {
          await this.#save({...item, status: 'completed'}); continue
        }
        if (item.next > now) continue
        const missed = config.interval === undefined ? 0 : Math.floor((now - item.next) / config.interval)
        const at = item.next + missed * (config.interval ?? 0)
        const next = Math.min(config.until ?? Number.MAX_SAFE_INTEGER, at + (config.interval ?? config.limits.timeout))
        if (!Number.isSafeInteger(at + config.limits.timeout) || config.interval !== undefined && next <= at) {
          await this.#save({...item, status: 'failed', reason: 'Schedule time exceeds representable clock bounds'}); continue
        }
        const previous = config.instance ?? item.executionId
        const busy = previous && this.#machine.inspect(this.#machine.queries.latest(previous))
        if (busy && (config.instance ? busy.status === 'running' : !busy.outcome) || missed > 0 && config.missed === 'skip') {
          await this.#save({...item, next, skipped: item.skipped + missed + 1, status: config.interval === undefined ? 'completed' : 'active'}); continue
        }
        item = await this.#save({...item, pending: at, next, skipped: item.skipped + missed})
        await this.#dispatch(item)
      }
    })
  }

  async run(): Promise<void> {
    await this.open()
    this.#loop ??= (async () => {
      while (!this.#lifetime.signal.aborted) {
        await this.tick()
        const wake = this.#wake = new AbortController(), now = this.#clock.now()
        const next = this.residency.wakeAt
        // Wake on management changes. A bounded wall-clock recheck also notices
        // suspend/clock correction; an empty scheduler owns no periodic poll.
        const delay = next === undefined ? 2147483647 : Math.max(0, Math.min(60000, next - now))
        try {await this.#clock.wait(delay, AbortSignal.any([this.#lifetime.signal, wake.signal]))}
        catch (error) {if (!wake.signal.aborted) throw error}
        finally {if (this.#wake === wake) this.#wake = undefined}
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
    const requestId = this.#request(item)
    const {timeout, ...limits} = config.limits
    try {
      // Existing receipts are read before inspecting replacement bindings or the
      // current time; accepted work survives expiry and resource changes.
      const receipt = this.#receipt(item)
      if (!receipt && (config.until !== undefined && this.#clock.now() >= config.until || this.#clock.now() >= at + timeout)) {
        const {pending: _, ...settled} = item
        return this.#save({...settled, skipped: item.skipped + 1, status: config.interval === undefined ? 'completed' : 'active'})
      }
      const within = receipt ? undefined : await this.#access.verify(config.root.$ref, config.entry, item.authority)
      this.#lifetime.signal.throwIfAborted()
      const executionId = receipt ?? (config.instance === undefined
        ? await this.#machine.invoke(config.root.$ref, config.entry, config.input,
          {...limits, deadline: at + timeout}, requestId, item.origin, this.#lifetime.signal, within)
        : (await this.#machine.sendInstance(config.instance, {id: requestId, content: config.input!, source: {schedule: item.id, at}},
          {...limits, deadline: at + timeout}, this.#lifetime.signal, this.#instance(config))).executionId)
      const {pending: _, ...settled} = item
      return await this.#save({...settled, runs: item.runs + 1, executionId, status: config.interval === undefined ? 'completed' : 'active'})
    } catch (error) {
      if (!this.#machine.available) throw error
      if (error instanceof InstanceBusy) {
        const {pending: _, ...settled} = item
        return this.#save({...settled, skipped: item.skipped + 1, status: config.interval === undefined ? 'completed' : 'active'})
      }
      return this.#save({...item, status: 'failed', reason: error instanceof Error ? error.message : 'Occurrence admission failed'})
    }
  }

  #request(item: Schedule): string {
    return `schedule:${address([item.id, item.pending!, ...(item.revision === undefined ? [] : [item.revision])]).slice(7)}`
  }

  #retire(item: Schedule): Schedule {
    if (item.pending === undefined) return item
    const executionId = this.#receipt(item)
    const {pending: _, ...settled} = item
    return {...settled, ...(executionId === undefined ? {skipped: item.skipped + 1} : {runs: item.runs + 1, executionId})}
  }

  #receipt(item: Schedule): string | undefined {
    return item.configuration.instance === undefined ? this.#machine.queries.request(this.#request(item))
      : this.#machine.queries.inputReceipt(item.configuration.instance, this.#request(item))?.executionId
  }

  async #authorize(configuration: ScheduleConfiguration, source: InvocationSource): Promise<InvocationAuthority> {
    const installation = this.#machine.installations.find(item => item.root === configuration.root)
    const entry = installation?.installation.exports.find(item => item.name === configuration.entry)
    if (!installation?.available || !entry) throw new InvocationRefusal(`Schedule export is unavailable: root=${configuration.root}, entry=${configuration.entry}. Choose an available prepared root and an exact public export from its inspection; scheduling does not build or prepare missing content.`)
    const authority = await this.#access.authorize(configuration.root, configuration.entry, source)
    if (configuration.instance === undefined) validateInput(installation.installation.bindings.find(item => item.id === entry.target)!.definition, configuration.input)
    else {
      this.#instance({...configuration, root: reference(configuration.root)})
      if (source.kind !== 'host') {
        const {caller, permissions: grants} = await this.#access.caller(source)
        if (!canAccessExecution(this.#machine, this.#machine.inspect(configuration.instance), {caller, grants}))
          throw new InvocationRefusal('Schedule instance is outside caller grants')
      }
    }
    return authority
  }

  #instance(configuration: Schedule['configuration']) {
    const id = configuration.instance!, machine = this.#machine
    const initial = machine.inspect(id), current = machine.inspect(machine.queries.latest(id)), origin = machine.executionOrigin(current.id)
    const retained = retainedExports(machine.installations, {...current, ...(origin === undefined ? {} : {origin})})
      .find(item => item.prepared.root === configuration.root.$ref && item.entry.name === configuration.entry)
    if (configuration.input === undefined || initial.parentCallId !== null || initial.previousExecutionId !== undefined
      || !initial.target.port?.input || !retained?.prepared.available || current.outcome && !machine.canResume(current.id))
      throw new InvocationRefusal('Schedule instance requires an initial input-capable root, exact available preparation, explicit input and supported continuation')
    return {permissions: current.permissions, target: current.target, idle: true, conditions: []}
  }

  #origin(configuration: ScheduleConfiguration): Json | undefined {
    if (configuration.agent === undefined) return undefined
    const selected = selectedAgentEntries(this.#machine).get(configuration.agent)
    if (!selected?.available || selected.selection.preparation !== configuration.root || selected.entry !== configuration.entry)
      throw new InvocationRefusal('Schedule agent must name an available public declaration for this exact preparation and export')
    return selected.origin
  }

  async receipt(request: string): Promise<Json | undefined> {
    const held = await this.#machine.state!.get('machine.schedules', `command:${address(request)}`)
    return held.value === null ? undefined : (held.value as {result: Json}).result
  }

  #command(request: string | undefined, operation: string, input: Json,
    apply: (signal: AbortSignal, command?: Command) => Promise<Schedule>, signal?: AbortSignal): Promise<Schedule> {
    return this.#serialize(async signal => {
      if (request === undefined) return apply(signal)
      if (!request || request.length > 256) throw new InvocationRefusal('Schedule changes require a bounded request identity')
      const held = await this.#machine.state!.get('machine.schedules', `command:${address(request)}`)
      if (held.value !== null) {
        const receipt = held.value as {operation: string; input: Json; result: Schedule}
        if (receipt.operation !== operation || address(receipt.input) !== address(input)) throw new InvocationRefusal('Conflicting schedule command request')
        return receipt.result
      }
      return apply(signal, {request, operation, input})
    }, signal)
  }

  async #save(item: Schedule, signal = this.#lifetime.signal, command?: Command): Promise<Schedule> {
    if (![item.runs, item.skipped, item.next, item.revision ?? 0].every(Number.isSafeInteger)) throw new Error('Schedule counters exceed representable bounds')
    const items = [...this.#items.filter(prior => prior.id !== item.id), immutable(item)]
    const changed = address(this.#items.find(prior => prior.id === item.id) ?? null) !== address(item)
    const writes = [
      ...(changed ? [{namespace: 'machine.schedules', key: 'entries', version: this.#version, value: items}] : []),
      ...(command ? [{namespace: 'machine.schedules', key: `command:${address(command.request)}`, version: 0,
        value: {operation: command.operation, input: command.input, result: item}}] : []),
    ]
    if (!writes.length) return item
    // Intent and its command receipt share one History commit. Recovery reads
    // that result even after later commands; it never repeats an old mutation.
    const saved = await this.#machine.state!.setBatch(writes, signal)
    if (changed) {this.#version = saved[0]!.version; this.#items = items}
    this.#wake?.abort()
    this.#log.emit(item.status === 'failed' ? 'warn' : 'info', 'schedule.updated', {targetId: item.id,
      outcome: item.status, count: item.runs, dropped: item.skipped, executionId: item.executionId, revision: this.#version})
    return item
  }

  #serialize<T>(operation: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const lifetime = signal ? AbortSignal.any([this.#lifetime.signal, signal]) : this.#lifetime.signal
    if (lifetime.aborted || this.#fault || this.#queued >= 64) return Promise.reject(new Error('Schedule admission is unavailable'))
    this.#queued++
    const result = this.#tail.then(() => {lifetime.throwIfAborted(); return operation(lifetime)})
    this.#tail = result.finally(() => { this.#queued-- }).catch(() => {})
    return result
  }
}
