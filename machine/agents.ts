import type { Machine } from './machine.ts'
import type { Clock } from './control/clock.ts'
import type { Limits } from './control/limits.ts'
import type { ExecutionView } from './control/execution.ts'
import { address, immutable, type Json } from './memory/value.ts'
import { isObject } from '../utils/object.ts'

type PublicEntry = Readonly<{ target: string; permissions: readonly string[]; conversation?: true }>
type ListedEntry = PublicEntry & Readonly<{ definition: Machine['targets'][number]['definition']; available: boolean; reason?: string; selection?: Machine['selections'][number] }>
export type Configuration = Readonly<{
  entry?: PublicEntry | undefined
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
  readonly #previews = new Map<string, Promise<string>>()

  constructor(machine: Machine, configuration: Configuration, clock: Clock) {
    if (configuration.executionId !== undefined && machine.inspect(configuration.executionId).target.id !== configuration.entry?.target) {
      throw new Error('Startup execution does not match the configured entry')
    }
    this.#machine = machine
    this.#configuration = immutable(configuration)
    this.#clock = clock
  }
  get entry(): string | undefined {
    const target = this.#configuration.entry?.target
    return target === undefined ? undefined : [...this.#public()].find(([, entry]) => entry.target === target)?.[0]
  }

  #public() {
    const configured = this.#machine.targets, installed = this.#machine.installations, selections = this.#machine.selections
    if (this.#targets === configured && this.#installations === installed && this.#selections === selections) return this.#entries
    const targets = new Map(configured.map(target => [target.id, target]))
    const entries = new Map<string, ListedEntry>()
    for (const entry of [...(this.#configuration.entry ? [this.#configuration.entry] : []), ...(this.#configuration.exports ?? [])]) {
      // Prepared applications derive membership from selections. A startup
      // pointer cannot keep an application installed after its removal.
      if (installed.some(item => item.installation.exports.some(candidate => candidate.target === entry.target))) continue
      const target = targets.get(entry.target)
      if (target) entries.set(target.id, { ...entry, definition: target.definition, available: true })
    }
    for (const selection of selections) {
      const selected = installed.find(item => item.root === selection.preparation)
      if (!selected) continue
      const {installation, available, reason} = selected
      const entry = installation.exports.find(entry => entry.name === selected.entry)
      if (entry) entries.set(`installation:${address([selection.id, entry.name]).slice(7)}`, {...entry, selection,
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
    const initial = (this.#public().get(target)?.target === this.#configuration.entry?.target ? this.#configuration.executionId : undefined)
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
      // The accepted opening survives a missing or removed startup selection.
      // The current host pointer is not the owner of retained work membership.
      || /^startup:\d+$/.test(execution.requestId ?? '')
      || /^(conversation|instance):[a-f0-9]{64}$/.test(execution.requestId ?? '')
  }

  #retained(target: string) {
    for (const {installation, available, reason} of this.#machine.installations) {
      const entry = installation.exports.find(entry => entry.target === target)
      if (entry) return {...entry, available, ...(reason === undefined ? {} : {reason})}
    }
    const configured = [this.#configuration.entry, ...(this.#configuration.exports ?? [])].find(entry => entry?.target === target)
    return configured ? {...configured, available: this.#machine.targets.some(item => item.id === target)} : undefined
  }

  instance(id: string) {
    const initial = this.#machine.inspect(id)
    const entry = this.#retained(initial.target.id)
    if (!this.#opened(initial)) throw new Error('Unknown public agent instance')
    const execution = this.#machine.inspect(this.#machine.queries.latest(id))
    const definition = initial.target.definition
    const available = entry?.available === true
    const continuable = available && this.#machine.canResume(execution.id)
    const reason = !available ? (entry && 'reason' in entry ? entry.reason : undefined) ?? 'Recorded agent binding is unavailable'
      : execution.outcome && !continuable ? 'This instance has finished and does not support continuation' : undefined
    const activity = this.#machine.queries.activity(id)
    // Interface metadata never decides lifetime. A continuing binding can wait
    // between bounded executions; outcome still describes the last work only.
    const status = !execution.outcome ? execution.status as 'running' | 'idle'
      : !available ? 'unknown' as const
      : continuable ? 'idle' as const : 'terminated' as const
    return immutable({ id, target: initial.target.id, name: definition.name, description: definition.description,
      ...(definition.title === undefined ? {} : {title: definition.title}),
      executionId: execution.id, conversation: entry?.conversation === true,
      ...(reason === undefined ? {} : {reason}),
      startedAt: activity.startedAt, updatedAt: activity.updatedAt, revision: activity.revision,
      acceptsInput: available && (execution.outcome ? continuable : execution.target.port?.input === true),
      available, status, outcome: execution.outcome, waitingInput: execution.waitingInput })
  }

  async describe(id: string) {
    const instance = this.instance(id), input = this.#machine.queries.activity(id).input
    if (input === null) return {...instance, preview: ''}
    let preview = this.#previews.get(input)
    if (!preview) {
      preview = this.#machine.value(input).then(value => {
        const brief = (text: string) => text.slice(0, 512).replace(/\s+/g, ' ').trim().slice(0, 200)
        if (typeof value === 'string') return brief(value)
        if (isObject(value) && Array.isArray(value.parts)) {
          return brief(value.parts.slice(0, 8).map(part => isObject(part)
            ? typeof part.text === 'string' ? brief(part.text)
              : typeof part.mediaType === 'string' ? `[${brief(typeof part.filename === 'string' ? part.filename : part.mediaType)}]` : ''
            : '').filter(Boolean).join(' '))
        }
        // Structured input is opaque application data. Do not stringify media
        // bytes or guess a task title from arbitrary nested fields.
        return Array.isArray(value) ? 'Structured input (array)' : isObject(value) ? 'Structured input (object)' : String(value)
      }).catch(error => { this.#previews.delete(input); throw error })
      this.#previews.set(input, preview)
    }
    return {...instance, preview: await preview}
  }

  async instances(after = 0, limit = 64, target?: string) {
    const page = this.#machine.queries.list({ roots: true, after, limit, ...(target === undefined ? {} : { target }) })
    return { ...page, items: await Promise.all(page.items.filter(execution => this.#opened(execution))
      .map(execution => this.describe(execution.id))) }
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
    if (!this.entry) throw new Error('No default entry is selected; invoke an explicit prepared export')
    return this.start(this.entry, input, requestId)
  }
  resume(id: string): Promise<string> {
    const previous = this.#machine.inspect(id), entry = this.#retained(previous.target.id)
    this.instance(this.#machine.queries.first(id))
    if (!entry || !this.#machine.canResume(id)) throw new Error('Instance does not support continuation')
    if (!entry.available) throw new Error('Agent is unavailable')
    return this.#machine.resume(id, this.#limits(), entry.permissions)
  }
}
