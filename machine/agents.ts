import type { Machine } from './machine.ts'
import type { Clock } from './control/clock.ts'
import type { Limits } from './control/limits.ts'
import type { ExecutionView } from './control/execution.ts'
import { address, encode, immutable, type Json } from './memory/value.ts'
import { isObject } from '../utils/object.ts'
import { reference } from './memory/memory.ts'
import type { AgentDeclaration } from './package.ts'
import {retainedExports, type Entry} from './installations.ts'
import {textEvidence} from './context/evidence.ts'
import type {ExecutionQuery} from './control/executions.ts'
import {reviewUpdate, requireUpdateReview} from './updates.ts'
import {validateInput} from './control/tool-definition.ts'

type PublicEntry = Readonly<{ target: string; permissions: readonly string[]; conversation?: true; origin?: Json }>
export const agentId = (installation: string, name: string): string => `installation:${address([installation, name]).slice(7)}`
type ListedEntry = PublicEntry & AgentDeclaration & Readonly<{name: string; origin: Json; available: boolean; acceptsEmptyInput: boolean; reason?: string; selection: Machine['selections'][number]}>

// All readers project the same selected declarations. This is neither a second
// installation registry nor authority to invoke an observed agent.
export function selectedAgentEntries(machine: Machine): ReadonlyMap<string, ListedEntry> {
  const entries = new Map<string, ListedEntry>()
  for (const selection of machine.selections) {
    const selected = machine.installations.find(item => item.root === selection.preparation)
    if (!selected) continue
    const {installation, available, reason} = selected
    for (const [name, agent] of Object.entries(selected.agents)) {
      const entry = installation.exports.find(entry => entry.name === agent.entry)!
      const binding = installation.bindings.find(binding => binding.id === entry.target)!
      let acceptsEmptyInput = false
      try {validateInput(binding.definition, undefined); acceptsEmptyInput = true} catch { /* Explicit input is required. */ }
      entries.set(agentId(selection.id, name), {...entry, ...agent, name, selection,
        origin: {preparation: reference(selected.root), agent: name, selection: selection.id}, available, acceptsEmptyInput,
        ...(reason === undefined ? {} : {reason})})
    }
  }
  return entries
}

export type WorkScope = Readonly<{caller: ExecutionView; grants: readonly string[]; configured?: readonly Entry[] | undefined}>
export function visibleExecution(machine: Machine, view: ExecutionView, scope: WorkScope): boolean {
  if (machine.queries.first(view.rootId) === machine.queries.first(scope.caller.rootId)) return true
  let root = machine.inspect(view.rootId)
  for (;;) {
    const origin = machine.executionOrigin(root.id)
    const configured = scope.configured?.some(entry => scope.grants.includes(entry.target) && entry.target === root.target.id
      && root.permissions.every(permission => scope.grants.includes(permission) || entry.permissions.includes(permission)))
    if (!configured && !retainedExports(machine.installations, {...root, ...(origin === undefined ? {} : {origin})})
      .some(({prepared}) => prepared.installation.permissions.every(permission => scope.grants.includes(permission)))) return false
    // Context includes earlier public exchanges. Narrowing a later preparation
    // must not disclose the earlier instance's more privileged history.
    if (!root.previousExecutionId) return true
    root = machine.inspect(root.previousExecutionId)
  }
}

export function executionEvidence(value: Json, limit = 1024) {
  const text = encode(textEvidence(value))
  const preview = new TextDecoder().decode(new TextEncoder().encode(text.slice(0, limit)).subarray(0, limit), {stream: true})
  return {value: reference(address(value)), preview, truncated: preview.length < text.length}
}

// Work context comes from accepted input/output and exact opening provenance.
// A new selection cannot relabel old work; private child traces stay private.
export async function describeExecution(machine: Machine, view: ExecutionView, context = true, configured?: readonly Entry[]) {
  const instance = machine.queries.first(view.rootId), activity = machine.queries.activity(view.id)
  const input = view.parentCallId === null ? activity.input : view.input
  const root = machine.inspect(view.rootId), origin = machine.executionOrigin(root.id)
  const retained = retainedExports(machine.installations, {...root, ...(origin === undefined ? {} : {origin})})[0]
  const agent = retained?.agent
  const recent = context && view.parentCallId === null ? machine.queries.recentMessages(view.id) : []
  return {executionId: view.id, instance, parentCallId: view.parentCallId,
    target: view.target.id, description: view.target.definition.description, status: machine.inspect(view.id).status,
    input: !!view.target.port?.input, output: !!view.target.port?.output,
    conversation: retained?.entry.conversation === true || configured?.some(entry => entry.target === root.target.id && entry.conversation === true) === true,
    acceptsInput: machine.hasTarget(view.target) && (view.outcome ? machine.canResume(view.id) : !!view.target.port?.input),
    latest: machine.queries.latest(view.id), updatedAt: activity.updatedAt,
    ...(agent ? {agent: {name: agent.id, title: agent.title, description: agent.description,
      ...(isObject(origin) && typeof origin.selection === 'string' ? {id: agentId(origin.selection, agent.id)} : {})}} : {}),
    ...(!context || input === null ? {} : {request: executionEvidence(await machine.value(input))}),
    recent: await Promise.all(recent.map(async item => ({executionId: item.executionId, sequence: item.record.sequence,
      direction: item.record.direction, at: item.at, ...executionEvidence(await machine.value(item.record.content))}))),
    ...(view.outcome ? {outcome: {status: view.outcome.status, ...(context ? executionEvidence(view.outcome) : {})}} : {})}
}

export async function describeWork(machine: Machine, scope: WorkScope, query: ExecutionQuery = {}, context = true) {
  const page = machine.queries.list({roots: true, reverse: true, limit: 32, ...query})
  return {...page, items: await Promise.all(page.items.filter(view => visibleExecution(machine, view, scope))
    .map(view => describeExecution(machine, view, context, scope.configured))),
    caller: {execution: scope.caller.id, instance: machine.queries.first(scope.caller.rootId), target: machine.inspect(scope.caller.rootId).target.id}}
}
export type Configuration = Readonly<{
  entry?: PublicEntry | undefined
  entrySelection?: Readonly<{id: string; agent?: string}> | undefined
  startup?: true | undefined
  limits: Omit<Limits, 'deadline'> & Readonly<{ timeout: number }>
  executionId?: string
}>

// Host startup and explicit opening both project the original Home from History.
// A host that started before setup finished has no captured execution pointer.
export function startupExecution(machine: Machine, configuration: Pick<Configuration, 'entry' | 'entrySelection' | 'startup' | 'executionId'>): string | undefined {
  if (configuration.executionId !== undefined) return machine.queries.latest(configuration.executionId)
  if (!configuration.startup) return undefined
  const selection = configuration.entrySelection, origin = configuration.entry?.origin
  const name = selection?.agent ?? (isObject(origin) && typeof origin.agent === 'string' ? origin.agent : undefined)
  let initial: string | undefined, opened: string | undefined, cursor = 0
  for (;;) {
    const page = machine.queries.list({roots: true, after: cursor, limit: 128})
    for (const execution of page.items) {
      const retained = execution.origin
      const startup = /^startup:\d+$/.test(execution.requestId ?? '')
      // Earlier explicit opens used the ordinary default conversation receipt.
      // Its exact public-agent identity can retain Home without rewriting History.
      const conversation = isObject(retained) && typeof retained.selection === 'string' && typeof retained.agent === 'string'
        && execution.requestId === `conversation:${address(agentId(retained.selection, retained.agent)).slice(7)}`
      if (!startup && !conversation) continue
      if (!startup && (selection ? selection.agent === undefined : name === undefined)) {
        const original = retainedExports(machine.installations, execution)[0]
        // An implicit entry chooses the sole authored agent, not whichever
        // conversation happened to be opened in a package with several agents.
        // Current package metadata cannot establish that historical choice.
        if (!original?.agent || Object.keys(original.prepared.agents).length !== 1) continue
      }
      const matches = selection
        ? isObject(retained) && retained.selection === selection.id && (name === undefined || retained.agent === name)
        : configuration.entry && execution.target.id === configuration.entry.target && (retained === undefined
          || isObject(retained) && isObject(origin) && retained.agent === origin.agent && retained.selection === origin.selection)
      if (matches) {
        if (startup) initial = execution.id
        else opened = execution.id
      }
    }
    if (!page.more) break
    cursor = page.cursor
  }
  const retained = initial ?? opened
  return retained === undefined ? undefined : machine.queries.latest(retained)
}

// Public exports, instances and their interfaces are projections, not another
// registry. An instance is the initial root plus its explicit continuations.
export class Agents {
  readonly #machine: Machine
  readonly #clock: Clock
  readonly #configuration: Configuration
  #installations: Machine['installations'] | undefined
  #selections: Machine['selections'] | undefined
  #entries: ReadonlyMap<string, ListedEntry> = new Map()
  readonly #previews = new Map<string, Promise<string>>()
  #startupRevision = -1
  #startupId: string | undefined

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
    const executionId = this.#startup()
    const instanceId = executionId === undefined ? undefined : this.#machine.queries.first(executionId)
    const origin = instanceId === undefined ? undefined : this.#machine.inspect(instanceId).origin
    const selected = this.#configuration.entrySelection
    const publicId = isObject(origin) && typeof origin.selection === 'string' && typeof origin.agent === 'string'
      ? agentId(origin.selection, origin.agent) : this.entry ?? (selected?.agent ? agentId(selected.id, selected.agent) : undefined)
    return { ...(publicId === undefined ? {} : {agentId: publicId}),
      ...(this.#configuration.entrySelection ? {installation: this.#configuration.entrySelection.id} : {}),
      ...(instanceId === undefined ? {} : {instanceId}) }
  }

  #startup(): string | undefined {
    if (this.#startupId === undefined && this.#startupRevision !== this.#machine.revision) {
      const execution = startupExecution(this.#machine, this.#configuration)
      this.#startupId = execution === undefined ? undefined : this.#machine.queries.first(execution)
      this.#startupRevision = this.#machine.revision
    }
    // The accepted opening never changes; only its explicit continuation tip
    // advances. A missing opening is a revision-scoped read projection.
    return this.#startupId === undefined ? undefined : this.#machine.queries.latest(this.#startupId)
  }

  #public() {
    const installed = this.#machine.installations, selections = this.#machine.selections
    if (this.#installations === installed && this.#selections === selections) return this.#entries
    const entries = selectedAgentEntries(this.#machine)
    this.#installations = installed
    this.#selections = selections
    this.#entries = entries
    return entries
  }

  current(target: string): string | undefined {
    const initial = (target === this.entry ? this.#startup() : undefined)
      ?? this.#machine.queries.request(`conversation:${address(target).slice(7)}`)
    return initial === undefined ? undefined : this.#machine.queries.latest(initial)
  }

  list() {
    return [...this.#public()].map(([id, entry]) => {
      const executionId = this.current(id)
      return { id, target: entry.target, name: entry.name, title: entry.title, description: entry.description,
        ...(entry.selection ? {selection: entry.selection} : {}),
        available: entry.available, ...(entry.reason === undefined ? {} : { reason: entry.reason }),
        ...(!entry.conversation ? {acceptsEmptyInput: entry.acceptsEmptyInput} : {}),
        conversation: entry.conversation === true, ...(executionId ? { executionId, instanceId: this.#machine.queries.first(executionId) } : {}) }
    })
  }

  pending() {
    return this.#machine.pendingInstallations.map(({selection, agents, reason}) => ({id: selection.id, version: selection.version, reason,
      agents: Object.entries(agents).map(([name, declaration]) => ({id: agentId(selection.id, name), name,
        title: declaration.title, description: declaration.description}))}))
  }

  #opened(execution: ExecutionView): boolean {
    if (execution.parentCallId !== null || execution.previousExecutionId !== undefined) return false
    const startup = this.#configuration.executionId
    return startup !== undefined && this.#machine.queries.first(startup) === execution.id
      // The accepted opening survives a missing or removed startup selection.
      // The current host pointer is not the owner of retained work membership.
      || /^startup:\d+$/.test(execution.requestId ?? '')
      || /^(conversation|instance|message):[a-f0-9]{64}$/.test(execution.requestId ?? '')
  }

  // Public work references are proved by the original admission receipt, not
  // by Tool names or by a model returning an object that looks like a receipt.
  // These are the existing Communication/Development request identities.
  callInstance(owner: string, callId: string): string | undefined {
    const machine = this.#machine
    const call = machine.inspect(owner).calls.find(call => call.id === callId)
    if (!call) return
    const key = address(callId).slice(7)
    let id = machine.queries.request(`message:${key}`) ?? machine.queries.request(`instance:${key}`)
    if (!id) {
      const result = call.outcome
      const receipt = result?.status === 'completed' && isObject(result.content) ? result.content : undefined
      if (typeof receipt?.executionId !== 'string') return
      try {machine.inspect(receipt.executionId)} catch {return}
      const first = machine.queries.first(receipt.executionId)
      const delivery = machine.queries.inputReceipt(first, `message:${callId}`)
      if (!delivery || delivery.executionId !== receipt.executionId) return
      const record = machine.inspect(delivery.executionId).ports[delivery.executionId]?.records[delivery.sequence - 1]
      if (record?.source?.call !== callId || record.source.execution !== owner) return
      id = first
    }
    const initial = machine.inspect(id)
    return this.#opened(initial) ? initial.id : undefined
  }

  #retained(initial: ExecutionView) {
    const inherited = this.#machine.executionOrigin(initial.id)
    if (inherited !== undefined) initial = {...initial, origin: inherited}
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
      available: this.#machine.hasTarget(initial.target)} : undefined
  }

  instance(id: string) {
    const initial = this.#machine.inspect(id)
    if (!this.#opened(initial)) throw new Error('Unknown public agent instance')
    const execution = this.#machine.inspect(this.#machine.queries.latest(id))
    const entry = this.#retained(execution)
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

  async history(id: string, options: Parameters<Machine['queries']['messages']>[1] = {}, pending?: string) {
    this.instance(id)
    const execution = this.#machine.status(this.#machine.queries.latest(id))
    const page = await this.#machine.queries.messages(id, options)
    return {...page, execution,
      ...(pending === undefined ? {} : {receipt: this.#machine.queries.inputReceipt(id, pending)})}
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
    const entry = this.#retained(this.#machine.inspect(id))
    this.instance(this.#machine.queries.first(id))
    if (!entry || !this.#machine.canResume(id)) throw new Error('Instance does not support continuation')
    if (!entry.available) throw new Error('Agent is unavailable')
    return this.#machine.resume(id, this.#limits(), entry.permissions)
  }

  // Update connections for unchanged packaged code at a terminal boundary.
  // The original instance and every accepted execution remain in History.
  reviewContinuation(instanceId: string, executionId: string, preparation: string) {
    const machine = this.#machine, state = machine.state
    this.instance(instanceId)
    const previous = machine.inspect(executionId), initial = machine.inspect(instanceId)
    if (!state || machine.queries.first(executionId) !== instanceId || !previous.outcome
      || previous.parentCallId !== null || !previous.target.port?.input) throw new Error('Stop the current response before updating this conversation')
    const origin = initial.origin
    if (!isObject(origin) || typeof origin.selection !== 'string' || typeof origin.agent !== 'string') throw new Error('Conversation has no retained public agent identity')
    const selected = this.#public().get(agentId(origin.selection, origin.agent))
    if (!selected?.available || !selected.conversation || selected.selection.preparation !== preparation) throw new Error('Select an available preparation of this same agent before updating the conversation')
    const inherited = machine.executionOrigin(previous.id)
    const before = retainedExports(machine.installations, {...previous, ...(inherited === undefined ? {} : {origin: inherited})})[0]
    const after = machine.installations.find(item => item.root === preparation)!
    if (!before || address(before.prepared.installation.package ?? null) !== address(after.installation.package ?? null)
      || address(before.prepared.installation.composition) !== address(after.installation.composition)
      || address(before.prepared.installation.permissions) !== address(after.installation.permissions)) {
      throw new Error('This update supports connection changes for the same code and permissions; a code or permission migration requires its own compatibility review')
    }
    const target = after.installation.bindings.find(item => item.id === selected.target)!
    if (!machine.hasTarget(target) || address(target.definition) !== address(previous.target.definition)
      || address(target.port ?? null) !== address(previous.target.port ?? null)) throw new Error('The selected conversation contract is incompatible')
    const next = machine.queries.latest(instanceId)
    if (next !== executionId && machine.inspect(next).previousExecutionId !== executionId) throw new Error('Conversation advanced; review its latest execution')
    const conditions = ['selected.installations', 'installations', 'machine.components', 'machine.permissions']
      .map(namespace => ({namespace, version: state.version(namespace)}))
    const request = {instanceId, executionId, preparation}
    const evidence = {previous: address(previous), target, permissions: selected.permissions, origin: selected.origin}
    return immutable({...request, target, permissions: selected.permissions, origin: selected.origin,
      ...reviewUpdate({owner: 'execution', activation: 'continuation', machineId: machine.id, generation: machine.generation, conditions}, request, evidence)})
  }

  async updateContinuation(instanceId: string, executionId: string, preparation: string, review: string) {
    const selected = this.reviewContinuation(instanceId, executionId, preparation)
    requireUpdateReview(review, selected)
    return this.#machine.updateContinuation(executionId, selected.target, selected.permissions, selected.origin, this.#limits(), selected.update.conditions)
  }
}
