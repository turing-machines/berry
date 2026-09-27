import type { Machine } from './machine.ts'
import type { Clock } from './control/clock.ts'
import type { Limits } from './control/limits.ts'
import type { ExecutionView } from './control/execution.ts'
import { address, immutable, type Json } from './memory/value.ts'

type PublicEntry = Readonly<{ target: string; permissions: readonly string[]; conversation?: true }>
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
  #entries = new Map<string, PublicEntry & Readonly<{ definition: Machine['targets'][number]['definition']; available: boolean; reason?: string }>>()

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
    const configured = this.#machine.targets, installed = this.#machine.installations
    if (this.#targets === configured && this.#installations === installed) return this.#entries
    const targets = new Map(configured.map(target => [target.id, target]))
    const entries = new Map<string, PublicEntry & Readonly<{ definition: Machine['targets'][number]['definition']; available: boolean; reason?: string }>>()
    for (const entry of [this.#configuration.entry, ...(this.#configuration.exports ?? [])]) {
      const target = targets.get(entry.target)
      if (target) entries.set(target.id, { ...entry, definition: target.definition, available: true })
    }
    for (const { installation, available, reason } of installed) for (const entry of installation.exports) {
      if (!entries.get(entry.target)?.available) entries.set(entry.target, { ...entry,
        definition: installation.bindings.find(target => target.id === entry.target)!.definition, available,
        ...(reason === undefined ? {} : { reason }) })
    }
    this.#targets = configured
    this.#installations = installed
    this.#entries = entries
    return entries
  }

  current(target: string): string | undefined {
    const initial = (target === this.entry ? this.#configuration.executionId : undefined)
      ?? this.#machine.queries.request(`conversation:${address(target).slice(7)}`)
    return initial === undefined ? undefined : this.#machine.queries.latest(initial)
  }

  list() {
    return [...this.#public().values()].map(entry => {
      const executionId = this.current(entry.target)
      return { id: entry.target, name: entry.definition.name, description: entry.definition.description,
        available: entry.available, ...(entry.reason === undefined ? {} : { reason: entry.reason }),
        conversation: entry.conversation === true, ...(executionId ? { executionId, instanceId: this.#machine.queries.first(executionId) } : {}) }
    })
  }

  #opened(execution: ExecutionView): boolean {
    if (execution.parentCallId !== null || execution.previousExecutionId !== undefined) return false
    const startup = this.#configuration.executionId
    return startup !== undefined && this.#machine.queries.first(startup) === execution.id
      || execution.requestId === `conversation:${address(execution.target.id).slice(7)}`
      || /^instance:[a-f0-9]{64}$/.test(execution.requestId ?? '')
  }

  instance(id: string) {
    const initial = this.#machine.inspect(id)
    const entry = this.#public().get(initial.target.id)
    if (!entry || !this.#opened(initial)) throw new Error('Unknown public agent instance')
    const execution = this.#machine.inspect(this.#machine.queries.latest(id))
    return immutable({ id, target: entry.target, executionId: execution.id, conversation: entry.conversation === true,
      available: entry.available, outcome: execution.outcome, waitingInput: execution.waitingInput })
  }

  instances(after = 0, limit = 64, target?: string) {
    const page = this.#machine.queries.list({ roots: true, after, limit, ...(target === undefined ? {} : { target }) })
    const entries = this.#public()
    return { ...page, items: page.items.filter(execution => this.#opened(execution) && entries.has(execution.target.id))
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
    return this.current(target) ?? this.#machine.start(target, undefined, entry.permissions, this.#limits(), `conversation:${address(target).slice(7)}`)
  }
  async start(target: string, input: Json | undefined, requestId: string): Promise<string> {
    const entry = this.#accepted(target)
    if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(requestId)) throw new Error('Invalid instance request ID')
    return this.#machine.start(target, input, entry.permissions, this.#limits(), `instance:${address([target, requestId]).slice(7)}`)
  }
  startEntry(input: Json | undefined, requestId: string): Promise<string> {
    return this.start(this.entry, input, requestId)
  }
  resume(id: string): Promise<string> {
    const previous = this.#machine.inspect(id), entry = this.#accepted(previous.target.id)
    if (!entry.conversation || previous.parentCallId !== null) throw new Error('Execution does not expose a public conversation')
    return this.#machine.resume(id, this.#limits(), entry.permissions)
  }
}
