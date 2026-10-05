import type { Machine } from './machine.ts'
import type { Clock } from './control/clock.ts'
import type { Limits } from './control/limits.ts'
import type { ExecutionView } from './control/execution.ts'
import { address, immutable, type Json } from './memory/value.ts'
import { isObject } from '../utils/object.ts'
import { reference } from './memory/memory.ts'
import type { AgentDeclaration } from './package.ts'
import {retainedExports} from './installations.ts'

type PublicEntry = Readonly<{ target: string; permissions: readonly string[]; conversation?: true; origin?: Json }>
export const agentId = (installation: string, name: string): string => `installation:${address([installation, name]).slice(7)}`
type ListedEntry = PublicEntry & AgentDeclaration & Readonly<{name: string; origin: Json; available: boolean; reason?: string; selection: Machine['selections'][number]}>
export type Configuration = Readonly<{
  entry?: PublicEntry | undefined
  entrySelection?: Readonly<{id: string; agent?: string}> | undefined
  startup?: true | undefined
  limits: Omit<Limits, 'deadline'> & Readonly<{ timeout: number }>
  executionId?: string
}>

// Public exports, instances and their interfaces are projections, not another
// registry. An instance is the initial root plus its explicit continuations.
export class Agents {
  readonly #machine: Machine
  readonly #clock: Clock
  readonly #configuration: Configuration
  #installations: Machine['installations'] | undefined
  #selections: Machine['selections'] | undefined
  #entries = new Map<string, ListedEntry>()
  readonly #previews = new Map<string, Promise<string>>()

  constructor(machine: Machine, configuration: Configuration, clock: Clock) {
    if (configuration.executionId !== undefined) {
      const initial = machine.inspect(machine.queries.first(configuration.executionId)), selection = configuration.entrySelection
      const origin = initial.origin, configured = configuration.entry?.origin
      const name = selection?.agent ?? (isObject(configured) ? configured.agent : undefined)
      if (selection ? !isObject(origin) || origin.selection !== selection.id || name !== undefined && origin.agent !== name
        : initial.target.id !== configuration.entry?.target) throw new Error('Startup execution does not match the configured entry')
    }
    this.#machine = machine
    this.#configuration = immutable(configuration)
    this.#clock = clock
  }
  get entry(): string | undefined {
    const configured = this.#configuration.entry
    const selection = this.#configuration.entrySelection
    if (!configured && !selection) return
    const origin = configured?.origin
    // Startup selects a logical public agent. Its already opened preparation
    // remains in History when that selection receives another release.
    const candidates = [...this.#public()].filter(([, entry]) => selection
      ? entry.selection.id === selection.id && (selection.agent === undefined || entry.name === selection.agent)
      : origin === undefined
      ? entry.target === configured!.target && address(entry.permissions) === address(configured!.permissions)
      : isObject(origin) && isObject(entry.origin) && entry.origin.selection === origin.selection && entry.name === origin.agent)
    return candidates.length === 1 ? candidates[0]![0] : undefined
  }

  get home() {
    if (!this.#configuration.startup && !this.#configuration.executionId) return undefined
    const instanceId = this.#configuration.executionId === undefined ? undefined : this.#machine.queries.first(this.#configuration.executionId)
    const origin = instanceId === undefined ? undefined : this.#machine.inspect(instanceId).origin
    const selected = this.#configuration.entrySelection
    const publicId = isObject(origin) && typeof origin.selection === 'string' && typeof origin.agent === 'string'
      ? agentId(origin.selection, origin.agent) : this.entry ?? (selected?.agent ? agentId(selected.id, selected.agent) : undefined)
    return { ...(publicId === undefined ? {} : {agentId: publicId}),
      ...(this.#configuration.entrySelection ? {installation: this.#configuration.entrySelection.id} : {}),
      ...(instanceId === undefined ? {} : {instanceId}) }
  }

  #public() {
    const installed = this.#machine.installations, selections = this.#machine.selections
    if (this.#installations === installed && this.#selections === selections) return this.#entries
    const entries = new Map<string, ListedEntry>()
    for (const selection of selections) {
      const selected = installed.find(item => item.root === selection.preparation)
      if (!selected) continue
      const {installation, available, reason} = selected
      for (const [name, agent] of Object.entries(selected.agents)) {
        const entry = installation.exports.find(entry => entry.name === agent.entry)!
        entries.set(agentId(selection.id, name), {...entry, ...agent, name, selection,
          origin: {preparation: reference(selected.root), agent: name, selection: selection.id}, available,
          ...(reason === undefined ? {} : { reason })})
      }
    }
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
      return { id, target: entry.target, name: entry.name, title: entry.title, description: entry.description,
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

  #retained(initial: ExecutionView) {
    const target = initial.target.id, origin = initial.origin
    const retained = retainedExports(this.#machine.installations, initial)[0]
    if (retained) {
      const {entry, prepared, agent} = retained
      // Without opening provenance, only the recorded technical definition can
      // identify earlier work. A matching package cannot supply public labels.
      const definition = agent ? {name: agent.id, title: agent.title, description: agent.description} : initial.target.definition
      return {...entry, ...definition, available: prepared.available, ...(prepared.reason === undefined ? {} : {reason: prepared.reason})}
    }
    if (origin !== undefined) return
    const configured = this.#configuration.entry?.target === target ? this.#configuration.entry : undefined
    return configured ? {...configured, permissions: initial.permissions, ...initial.target.definition,
      available: this.#machine.targets.some(item => address(item) === address(initial.target))} : undefined
  }

  instance(id: string) {
    const initial = this.#machine.inspect(id)
    const entry = this.#retained(initial)
    if (!this.#opened(initial)) throw new Error('Unknown public agent instance')
    const execution = this.#machine.inspect(this.#machine.queries.latest(id))
    const definition = entry ?? initial.target.definition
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
    const origin = initial.origin
    const publicId = entry && isObject(origin) && typeof origin.selection === 'string' && typeof origin.agent === 'string'
      ? agentId(origin.selection, origin.agent) : undefined
    return immutable({ id, target: initial.target.id, name: definition.name, description: definition.description,
      ...(publicId === undefined ? {} : {agentId: publicId}),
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
    return this.current(target) ?? this.#machine.start(entry.target, undefined, entry.permissions, this.#limits(), `conversation:${address(target).slice(7)}`, entry.origin)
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
    return this.#machine.start(entry.target, input, entry.permissions, this.#limits(), request, entry.origin)
  }
  startEntry(input: Json | undefined, requestId: string): Promise<string> {
    if (!this.entry) throw new Error('No default entry is selected; invoke an explicit prepared export')
    return this.start(this.entry, input, requestId)
  }
  resume(id: string): Promise<string> {
    const entry = this.#retained(this.#machine.inspect(this.#machine.queries.first(id)))
    this.instance(this.#machine.queries.first(id))
    if (!entry || !this.#machine.canResume(id)) throw new Error('Instance does not support continuation')
    if (!entry.available) throw new Error('Agent is unavailable')
    return this.#machine.resume(id, this.#limits(), entry.permissions)
  }
}
