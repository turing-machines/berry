import type { Machine } from './machine.ts'
import type { Clock } from './control/clock.ts'
import type { Limits } from './control/limits.ts'
import type { ExecutionView } from './control/execution.ts'
import { address, immutable, type Json } from './memory/value.ts'

type PublicEntry = Readonly<{ target: string; permissions: readonly string[]; conversation?: true }>
type ListedEntry = PublicEntry & Readonly<{ definition: Machine['targets'][number]['definition']; available: boolean; reason?: string; selection?: Machine['selections'][number] }>
export type Configuration = Readonly<{
  entry: PublicEntry
  exports?: readonly PublicEntry[]
  limits: Omit<Limits, 'deadline'> & Readonly<{ timeout: number }>
  executionId?: string
}>

// Public exports, instances and their interfaces are projections, not another
// registry. An instance is the initial root plus its explicit continuations.
export class Agents {
  readonly #machine: Machine
  readonly #clock: Clock
  readonly #configuration: Configuration
  #targets: Machine['targets'] | undefined
  #installations: Machine['installations'] | undefined
  #selections: Machine['selections'] | undefined
  #entries = new Map<string, ListedEntry>()

  constructor(machine: Machine, configuration: Configuration, clock: Clock) {
    if (configuration.executionId !== undefined && machine.inspect(configuration.executionId).target.id !== configuration.entry.target) {
      throw new Error('Startup execution does not match the configured entry')
    }
    this.#machine = machine
    this.#configuration = immutable(configuration)
    this.#clock = clock
  }
  get entry(): string { return this.#configuration.entry.target }

  #public() {
    const configured = this.#machine.targets, installed = this.#machine.installations, selections = this.#machine.selections
    if (this.#targets === configured && this.#installations === installed && this.#selections === selections) return this.#entries
    const targets = new Map(configured.map(target => [target.id, target]))
    const entries = new Map<string, ListedEntry>()
    for (const entry of [this.#configuration.entry, ...(this.#configuration.exports ?? [])]) {
      const target = targets.get(entry.target)
      if (target) entries.set(target.id, { ...entry, definition: target.definition, available: true })
    }
    for (const selection of selections) {
      const selected = installed.find(item => item.root === selection.root)
      if (!selected) continue
      const {installation, available, reason} = selected
      for (const entry of installation.exports) if (!entries.has(entry.target)) entries.set(`installation:${address([selection.id, entry.name]).slice(7)}`, {...entry, selection,
        definition: installation.bindings.find(target => target.id === entry.target)!.definition, available,
        ...(reason === undefined ? {} : { reason })})
    }
    this.#targets = configured
    this.#installations = installed
    this.#selections = selections
    this.#entries = entries
    return entries
  }

  current(target: string): string | undefined {
    const initial = (target === this.entry ? this.#configuration.executionId : undefined)
      ?? this.#machine.queries.request(`conversation:${address(target).slice(7)}`)
    return initial === undefined ? undefined : this.#machine.queries.latest(initial)
  }

  list() {
    return [...this.#public()].map(([id, entry]) => {
      const executionId = this.current(id)
      return { id, target: entry.target, name: entry.definition.name, ...(entry.definition.title === undefined ? {} : {title: entry.definition.title}), description: entry.definition.description,
        ...(entry.selection ? {selection: entry.selection} : {}),
        available: entry.available, ...(entry.reason === undefined ? {} : { reason: entry.reason }),
        conversation: entry.conversation === true, ...(executionId ? { executionId, instanceId: this.#machine.queries.first(executionId) } : {}) }
    })
  }

  #opened(execution: ExecutionView): boolean {
    if (execution.parentCallId !== null || execution.previousExecutionId !== undefined) return false
    const startup = this.#configuration.executionId
    return startup !== undefined && this.#machine.queries.first(startup) === execution.id
      || /^(conversation|instance):[a-f0-9]{64}$/.test(execution.requestId ?? '')
  }

  #retained(target: string) {
    const configured = [this.#configuration.entry, ...(this.#configuration.exports ?? [])].find(entry => entry.target === target)
    if (configured) return {...configured, available: this.#machine.targets.some(item => item.id === target)}
    for (const {installation, available, reason} of this.#machine.installations) {
      const entry = installation.exports.find(entry => entry.target === target)
      if (entry) return {...entry, available, ...(reason === undefined ? {} : {reason})}
    }
    return undefined
  }

  instance(id: string) {
    const initial = this.#machine.inspect(id)
    const entry = this.#retained(initial.target.id)
    if (!this.#opened(initial)) throw new Error('Unknown public agent instance')
    const execution = this.#machine.inspect(this.#machine.queries.latest(id))
    const definition = initial.target.definition
    return immutable({ id, target: initial.target.id, name: definition.name, description: definition.description,
      ...(definition.title === undefined ? {} : {title: definition.title}),
      executionId: execution.id, conversation: entry?.conversation === true,
      ...(entry && 'reason' in entry && entry.reason !== undefined ? {reason: entry.reason} : {}),
      available: entry?.available === true, outcome: execution.outcome, waitingInput: execution.waitingInput })
  }

  instances(after = 0, limit = 64, target?: string) {
    const page = this.#machine.queries.list({ roots: true, after, limit, ...(target === undefined ? {} : { target }) })
    return { ...page, items: page.items.filter(execution => this.#opened(execution))
      .map(execution => this.instance(execution.id)) }
  }

  #accepted(target: string) {
    const entry = this.#public().get(target)
    if (!entry) throw new Error('Unknown public agent')
    if (!entry.available) throw new Error(entry.reason ?? 'Agent is unavailable')
    return entry
  }
  #limits(): Limits {
    const { timeout, ...budget } = this.#configuration.limits
    return { ...budget, deadline: this.#clock.now() + timeout }
  }

  // The default conversation-opening policy reuses one chain. Explicit instance
  // creation below is independent of this UI policy and of interface support.
  async open(target: string): Promise<string> {
    const entry = this.#accepted(target)
    if (!entry.conversation) throw new Error('Agent does not expose a conversation')
    return this.current(target) ?? this.#machine.start(entry.target, undefined, entry.permissions, this.#limits(), `conversation:${address(target).slice(7)}`)
  }
  async start(target: string, input: Json | undefined, requestId: string): Promise<string> {
    if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(requestId)) throw new Error('Invalid instance request ID')
    const request = `instance:${address([target, requestId]).slice(7)}`
    const accepted = this.#machine.queries.request(request)
    if (accepted !== undefined) {
      const initial = this.#machine.inspect(this.#machine.queries.first(accepted))
      if (initial.input !== (input === undefined ? null : address(input))) throw new Error('Instance request ID was already used with different input')
      return initial.id
    }
    const entry = this.#accepted(target)
    return this.#machine.start(entry.target, input, entry.permissions, this.#limits(), request)
  }
  startEntry(input: Json | undefined, requestId: string): Promise<string> {
    return this.start(this.entry, input, requestId)
  }
  resume(id: string): Promise<string> {
    const previous = this.#machine.inspect(id), entry = this.#retained(previous.target.id)
    this.instance(this.#machine.queries.first(id))
    if (!entry?.conversation || previous.parentCallId !== null) throw new Error('Execution does not expose a public conversation')
    if (!entry.available) throw new Error('Agent is unavailable')
    return this.#machine.resume(id, this.#limits(), entry.permissions)
  }
}
