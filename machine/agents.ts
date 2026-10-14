import type { Machine } from './machine.ts'
import {UnavailableBinding} from './control/bindings.ts'
import type { Clock } from './control/clock.ts'
import { validateLimits, type Limits } from './control/limits.ts'
import type { ExecutionView } from './control/execution.ts'
import { address, encode, immutable, type Json } from './memory/value.ts'
import { isObject } from '../utils/object.ts'
import { reference } from './memory/memory.ts'
import type { AgentDeclaration } from './package.ts'
import {retainedExports, preparedCallablePresentation, type Entry, type CompositionRequirements} from './installations.ts'
import type {Target} from './control/call.ts'
import {textEvidence} from './context/evidence.ts'
import type {ExecutionQuery} from './control/executions.ts'
import {reviewUpdate, requireUpdateReview} from './updates.ts'
import {validateInput} from './control/tool-definition.ts'
import {validateMessage, type Message} from './ports/port.ts'
import {AgentPermissions} from './agent-permissions.ts'

type PublicEntry = Readonly<{ target: string; permissions: readonly string[]; conversation?: true; origin?: Json }>
export const conversationRequest = (agent: string, input?: Json) => `conversation:${address(input === undefined ? agent : [agent, input]).slice(7)}`

// Control's atomic request index owns keyed openings, including an acknowledgement
// lost across a later source selection. It never substitutes the original input.
export async function openConversation(machine: Machine, agent: string, entry: PublicEntry, input: Json | undefined, limits: Limits, signal?: AbortSignal): Promise<string> {
  const request = conversationRequest(agent, input)
  const existing = () => {
    const prior = machine.queries.request(request)
    if (prior === undefined) return undefined
    const root = machine.inspect(machine.queries.first(prior))
    if (root.input !== (input === undefined ? null : address(input))) throw new Error('Conversation opening input differs from its original receipt')
    return root.id
  }
  const prior = existing()
  if (prior !== undefined) return prior
  if (!entry.conversation) throw new Error('Agent does not expose a conversation')
  try {return await machine.start(entry.target, input, entry.permissions, limits, request, entry.origin, signal)}
  catch (error) {const accepted = existing(); if (accepted !== undefined) return accepted; throw error}
}
const settingsNamespace = AgentPermissions.namespace
export type ConversationSettings = Readonly<{instanceId: string; title: string; version: number; preparation: string; appliedPreparation: string;
  permissions: readonly string[]; appliedPermissions: readonly string[]; status: 'applied' | 'pending' | 'unavailable'; reason?: string;
  choices: readonly (CompositionRequirements['permissions'][number] & Readonly<{
    selected?: Pick<Target, 'version' | 'delegation'>; applied?: Pick<Target, 'version' | 'delegation'>
  }>)[]}>
export const agentId = (installation: string, name: string): string => `installation:${address([installation, name]).slice(7)}`
type ListedEntry = PublicEntry & AgentDeclaration & Readonly<{name: string; origin: Json; available: boolean; preparing?: true; acceptsEmptyInput: boolean; reason?: string; selection: Machine['selections'][number]}>

// All readers project the same selected declarations. This is neither a second
// installation registry nor authority to invoke an observed agent.
export function selectedAgentEntries(machine: Machine): ReadonlyMap<string, ListedEntry> {
  const entries = new Map<string, ListedEntry>()
  for (const selection of machine.selections) {
    const selected = machine.installations.find(item => item.root === selection.preparation)
    if (!selected) continue
    const {installation, available, preparing, reason} = selected
    for (const [name, agent] of Object.entries(selected.agents)) {
      const entry = installation.exports.find(entry => entry.name === agent.entry)!
      const binding = installation.bindings.find(binding => binding.id === entry.target)!
      let acceptsEmptyInput = false
      try {validateInput(binding.definition, undefined); acceptsEmptyInput = true} catch { /* Explicit input is required. */ }
      entries.set(agentId(selection.id, name), {...entry, ...agent, name, selection,
        origin: {preparation: reference(selected.root), agent: name, selection: selection.id}, available, acceptsEmptyInput,
        ...(preparing ? {preparing} : {}),
        ...(reason === undefined ? {} : {reason})})
    }
  }
  return entries
}

export type WorkScope = Readonly<{caller: ExecutionView; grants: readonly string[]; configured?: readonly Entry[] | undefined}>
export function canAccessExecution(machine: Machine, view: ExecutionView, scope: WorkScope): boolean {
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

export function executionAccess(machine: Machine, view: ExecutionView, scope: WorkScope): 'context' | 'metadata' | undefined {
  if (canAccessExecution(machine, view, scope)) return 'context'
  const root = machine.inspect(view.rootId), origin = machine.executionOrigin(root.id)
  // A public declaration establishes observability, never conversation or
  // command authority. Technical roots cannot infer this role from their name.
  return retainedExports(machine.installations, {...root, ...(origin === undefined ? {} : {origin})})
    .some(item => item.agent !== undefined) ? 'metadata' : undefined
}

export function executionEvidence(value: Json, limit = 1024) {
  const text = encode(textEvidence(value))
  const preview = new TextDecoder().decode(new TextEncoder().encode(text.slice(0, limit)).subarray(0, limit), {stream: true})
  return {value: reference(address(value)), preview, truncated: preview.length < text.length}
}

// Work context comes from accepted input/output and exact opening provenance.
// A new selection cannot relabel old work; private child traces stay private.
export async function describeExecution(machine: Machine, view: ExecutionView,
  options: Readonly<{context?: boolean; configured?: readonly Entry[] | undefined; access?: 'context' | 'metadata'}> = {}) {
  const {configured, access = 'context'} = options, context = options.context !== false && access === 'context'
  const instance = machine.queries.first(view.rootId), activity = machine.queries.activity(view.id)
  const input = view.parentCallId === null ? activity.input : view.input
  const root = machine.inspect(view.rootId), origin = machine.executionOrigin(root.id)
  const retained = retainedExports(machine.installations, {...root, ...(origin === undefined ? {} : {origin})})[0]
  const agent = retained?.agent
  const recent = context ? machine.queries.recentMessages(view.id) : []
  const calls = [...view.calls.filter(call => !call.outcome), ...view.calls.filter(call => call.outcome).reverse()]
  return {executionId: view.id, instance, rootExecutionId:view.rootId,parentCallId: view.parentCallId,
    parentExecutionId:view.parentCallId===null?null:machine.queries.owner(view.parentCallId)??null,
    target: view.target.id, description: view.target.definition.description, status: machine.inspect(view.id).status,
    waitingInput: view.waitingInput,
    calls: {items: calls.slice(0, 8).map(call => ({id: call.id, name: call.target?.definition.name ?? null,
      status: call.outcome?.status ?? (call.childId ? machine.inspect(call.childId).status : call.dispatched ? 'running' : 'accepted'),
      async: call.async === true, childExecutionId: call.childId})), total: calls.length, complete: calls.length <= 8},
    input: !!view.target.port?.input, output: !!view.target.port?.output,
    conversation: retained?.entry.conversation === true || configured?.some(entry => entry.target === root.target.id && entry.conversation === true) === true,
    access, acceptsInput: access === 'context' && machine.hasTarget(view.target) && (view.outcome ? view.parentCallId===null && machine.canResume(view.id) : !!view.target.port?.input),
    latest: machine.queries.latest(view.id), updatedAt: activity.updatedAt,
    ...(agent ? {agent: {name: agent.id, title: agent.title, description: agent.description,
      ...(isObject(origin) && typeof origin.selection === 'string' ? {id: agentId(origin.selection, agent.id)} : {})}} : {}),
    ...(!context || input === null ? {} : {request: executionEvidence(await machine.value(input))}),
    recent: await Promise.all(recent.map(async item => ({executionId: item.executionId, sequence: item.record.sequence,
      direction: item.record.direction, at: item.at, ...executionEvidence(await machine.value(item.record.content))}))),
    ...(view.outcome ? {outcome: {status: view.outcome.status, ...(context ? executionEvidence(await machine.outcome(view.outcome)) : {})}} : {})}
}

export async function describeWork(machine: Machine, scope: WorkScope, query: ExecutionQuery = {}, context = true) {
  const page = machine.queries.list({roots: true, reverse: true, limit: 32, ...query})
  const items = []
  for (const view of page.items) {
    const access = executionAccess(machine, view, scope)
    if (access) items.push(await describeExecution(machine, view, {context, configured: scope.configured, access}))
  }
  return {...page, items,
    scope: 'Public agent activity and accessible work, in bounded reverse admission order. Metadata-only items omit requests, messages and results and cannot be commanded. Call lists prefer open calls and may be incomplete. Private technical roots are excluded.',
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
    const pending = selected && this.pending().find(item => item.id === selected.id)?.agents
    const publicId = isObject(origin) && typeof origin.selection === 'string' && typeof origin.agent === 'string'
      ? agentId(origin.selection, origin.agent) : this.entry ?? (selected?.agent ? agentId(selected.id, selected.agent)
        : pending?.length === 1 ? pending[0]!.id : undefined)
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
        ...(entry.welcome === undefined ? {} : {welcome: entry.welcome}),
        ...(entry.selection ? {selection: entry.selection} : {}),
        available: entry.available, ...(entry.reason === undefined ? {} : { reason: entry.reason }),
        ...(entry.preparing ? {preparing: entry.preparing} : {}),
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
      || /^schedule:[a-f0-9]{64}$/.test(execution.requestId ?? '')
        && retainedExports(this.#machine.installations, execution).some(item => item.agent !== undefined)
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
      const definition = agent ? {name: agent.id, title: agent.title, description: agent.description,
        ...(agent.welcome === undefined ? {} : {welcome: agent.welcome})} : initial.target.definition
      return {...entry, ...definition, welcome: agent?.welcome, available: prepared.available,
        ...(prepared.preparing ? {preparing: prepared.preparing} : {}),
        ...(prepared.reason === undefined ? {} : {reason: prepared.reason})}
    }
    if (origin !== undefined) return
    const configured = this.#configuration.entry?.target === target ? this.#configuration.entry : undefined
    return configured ? {...configured, permissions: initial.permissions, ...initial.target.definition,
      welcome: undefined, available: this.#machine.hasTarget(initial.target)} : undefined
  }

  instance(id: string) {
    const initial = this.#machine.inspect(id)
    if (!this.#opened(initial)) throw new Error('Unknown public agent instance')
    const execution = this.#machine.inspect(this.#machine.queries.latest(id))
    const entry = this.#retained(execution)
    const definition: Pick<AgentDeclaration, 'description' | 'welcome'> & {name: string; title?: string} = entry ?? initial.target.definition
    const available = entry?.available === true
    const preparing = !!entry && 'preparing' in entry && entry.preparing === true
    const continuable = available && this.#machine.canResume(execution.id)
    const reason = preparing ? undefined : !available ? (entry && 'reason' in entry ? entry.reason : undefined) ?? 'Recorded agent binding is unavailable'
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
      ...(entry?.welcome === undefined ? {} : {welcome: entry.welcome}),
      executionId: execution.id, conversation: entry?.conversation === true,
      ...(preparing ? {preparing: true as const} : {}),
      ...(reason === undefined ? {} : {reason}),
      startedAt: activity.startedAt, updatedAt: activity.updatedAt, revision: activity.revision,
      acceptsInput: available && (execution.outcome ? continuable : execution.target.port?.input === true),
      available, status, outcome: execution.outcome, waitingInput: execution.waitingInput })
  }

  async describe(id: string) {
    const instance = this.instance(id), input = this.#machine.queries.activity(id).input
    const outcome = instance.outcome ? await this.#machine.outcome(instance.outcome) : null
    if (input === null) return {...instance, outcome, preview: ''}
    // History owns bounded value caching; the projection retains no growing
    // inventory of every input ever visited in the work list.
    const value = await this.#machine.value(input)
    const brief = (text: string) => text.slice(0, 512).replace(/\s+/g, ' ').trim().slice(0, 200)
    let preview: string
    if (typeof value === 'string') preview = brief(value)
    else if (isObject(value) && Array.isArray(value.parts)) {
      preview = brief(value.parts.slice(0, 8).map(part => isObject(part)
        ? typeof part.text === 'string' ? brief(part.text)
          : typeof part.mediaType === 'string' ? `[${brief(typeof part.filename === 'string' ? part.filename : part.mediaType)}]` : ''
        : '').filter(Boolean).join(' '))
    } else {
      // Structured input is opaque application data. Do not stringify media
      // bytes or guess a task title from arbitrary nested fields.
      preview = Array.isArray(value) ? 'Structured input (array)' : isObject(value) ? 'Structured input (object)' : String(value)
    }
    return {...instance, outcome, preview}
  }

  async instances(after = 0, limit = 64, target?: string) {
    const page = this.#machine.queries.list({ roots: true, after, limit, ...(target === undefined ? {} : { target }) })
    return { ...page, items: await Promise.all(page.items.filter(execution => this.#opened(execution))
      .map(execution => this.describe(execution.id))) }
  }

  async history(id: string, options: Parameters<Machine['queries']['messages']>[1] = {}, pending?: string) {
    this.instance(id)
    const execution = await this.#machine.status(this.#machine.queries.latest(id))
    const page = await this.#machine.queries.messages(id, options)
    return {...page, execution,
      ...(pending === undefined ? {} : {receipt: this.#machine.queries.inputReceipt(id, pending)})}
  }

  // A workspace projects an execution without registering a public agent or
  // opening another instance. Roots and children share the client view.
  async workspace(id: string) {
    const machine=this.#machine, view=machine.inspect(id)
    if(view.parentCallId===null && this.#opened(machine.inspect(machine.queries.first(id))))return this.describe(machine.queries.first(id))
    const state=await machine.status(id), activity=machine.queries.activity(id)
    return {id:view.id,target:view.target.id,name:view.target.definition.name,
      ...(view.target.definition.title ? {title:view.target.definition.title}:{}),description:view.target.definition.description,
      executionId:view.id,conversation:!!view.target.port?.output,available:machine.hasTarget(view.target),
      startedAt:activity.startedAt,updatedAt:activity.updatedAt,revision:activity.revision,
      preview:view.input===null?'':encode(executionEvidence(await machine.value(view.input))),
      acceptsInput:!view.outcome && !!view.target.port?.input && machine.hasTarget(view.target),
      status:view.outcome ? 'terminated' as const : state.status==='idle'?'idle' as const:'running' as const,
      outcome:state.outcome,waitingInput:view.waitingInput}
  }

  async #accepted(target: string, signal?: AbortSignal) {
    let entry = this.#public().get(target)
    if (!entry) throw new Error('Unknown public agent')
    if (entry.preparing) {
      const selected = entry.selection
      await this.#machine.readyPreparation(selected.preparation!, signal)
      entry = this.#public().get(target)
      if (!entry || entry.selection.version !== selected.version || entry.selection.preparation !== selected.preparation)
        throw new Error('Agent selection changed while its preparation was loading')
    }
    signal?.throwIfAborted()
    if (!entry.available) throw new Error(entry.reason ?? 'Agent is unavailable')
    return entry
  }
  #limits(): Limits {
    const { timeout, ...budget } = this.#configuration.limits
    return { ...budget, deadline: this.#clock.now() + timeout }
  }

  // The default conversation-opening policy reuses one chain. Explicit instance
  // creation below is independent of this UI policy and of interface support.
  async open(target: string, input?: Json, signal?: AbortSignal): Promise<string> {
    // Reopening the retained view requires no implementation acquisition.
    // Only a genuinely new opening joins this selected preparation's loading.
    if (input === undefined && this.#public().get(target)?.conversation) {
      const current = this.current(target)
      if (current) return current
    }
    const entry = await this.#accepted(target, signal)
    if (!entry.conversation) throw new Error('Agent does not expose a conversation')
    if (input === undefined) {const current = this.current(target); if (current) return current}
    return this.#machine.queries.latest(await openConversation(this.#machine, target, entry, input, this.#limits(), signal))
  }
  async start(target: string, input: Json | undefined, requestId: string, signal?: AbortSignal): Promise<string> {
    if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(requestId)) throw new Error('Invalid instance request ID')
    const request = `instance:${address([target, requestId]).slice(7)}`
    const accepted = this.#machine.queries.request(request)
    if (accepted !== undefined) {
      const initial = this.#machine.inspect(this.#machine.queries.first(accepted))
      if (initial.input !== (input === undefined ? null : address(input))) throw new Error('Instance request ID was already used with different input')
      return initial.id
    }
    const entry = await this.#accepted(target, signal)
    return this.#machine.start(entry.target, input, entry.permissions, this.#limits(), request, entry.origin, signal)
  }
  startEntry(input: Json | undefined, requestId: string, signal?: AbortSignal): Promise<string> {
    if (!this.entry) throw new Error('No default entry is selected; invoke an explicit prepared export')
    return this.start(this.entry, input, requestId, signal)
  }
  async resume(id: string, signal?: AbortSignal): Promise<string> {
    await this.#readyInstance(this.#machine.queries.first(id), signal)
    const entry = this.#retained(this.#machine.inspect(id))
    this.instance(this.#machine.queries.first(id))
    if (!entry || !this.#machine.canResume(id)) throw new Error('Instance does not support continuation')
    if (!entry.available) throw new Error('Agent is unavailable')
    return this.#machine.resume(id, this.#limits(), entry.permissions)
  }

  #continuation(instanceId: string, executionId: string, preparation: string, resetState = false) {
    const machine = this.#machine, state = machine.state
    this.instance(instanceId)
    const previous = machine.inspect(executionId), initial = machine.inspect(instanceId)
    if (!state || machine.queries.first(executionId) !== instanceId || !previous.outcome && previous.status !== 'idle'
      || previous.parentCallId !== null || !previous.target.port?.input) throw new Error('Stop the current response before updating this conversation')
    const origin = initial.origin
    if (!isObject(origin) || typeof origin.selection !== 'string' || typeof origin.agent !== 'string') throw new Error('Conversation has no retained public agent identity')
    const inherited = machine.executionOrigin(previous.id)
    const before = retainedExports(machine.installations, {...previous, ...(inherited === undefined ? {} : {origin: inherited})})[0]
    const after = machine.installations.find(item => item.root === preparation)
    if (!after?.available) throw new Error('Conversation preparation is unavailable')
    const agent = Object.hasOwn(after.agents, origin.agent) ? after.agents[origin.agent] : undefined
    const entry = agent && after.installation.exports.find(item => item.name === agent.entry)
    if (!entry?.conversation) throw new Error('Preparation does not expose the original conversational agent')
    const target = after.installation.bindings.find(item => item.id === entry.target)!
    // Welcome copy belongs to the empty-conversation presentation, not the
    // retained conversation's identity or callable contract.
    const metadata = (item: typeof after) => item.package ? {...item.package, content: null,
      agents: Object.fromEntries(Object.entries(item.agents).map(([id, {welcome, ...declaration}]) => [id, declaration])),
    } : null
    if (!before || address(metadata(before.prepared)) !== address(metadata(after)))
      throw new Error('Conversation updates require the same package identity and public declarations')
    if (address(before.prepared.installation.composition) !== address(after.installation.composition)
      && !machine.supportsSourceUpdate(target, resetState))
      throw new Error('This implementation supports configuration changes for the same code only')
    if (!machine.hasTarget(target) || address(target.definition) !== address(previous.target.definition)
      || address(target.port ?? null) !== address(previous.target.port ?? null)) throw new Error('The selected conversation contract is incompatible')
    const next = machine.queries.latest(instanceId)
    if (next !== executionId && machine.inspect(next).previousExecutionId !== executionId) throw new Error('Conversation advanced; review its latest execution')
    return {previous, target, prepared: after, retained: before.prepared, permissions: entry.permissions,
      origin: {preparation: reference(preparation), agent: origin.agent, selection: origin.selection}}
  }

  // Explicitly update a selected preparation at a quiescent boundary. The
  // implementation owns compatibility of authored changes and retained state.
  // The original instance and every accepted execution remain in History.
  reviewContinuation(instanceId: string, executionId: string, preparation: string, resetState = false, input?: Json) {
    const machine = this.#machine, state = machine.state!
    if (input !== undefined && !resetState) throw new Error('Replacement input requires an explicitly fresh source continuation')
    const selected = this.#continuation(instanceId, executionId, preparation, resetState)
    const current = this.#public().get(agentId(selected.origin.selection, selected.origin.agent))
    const defaults = machine.installations.find(item => item.root === current?.selection.preparation)
    // Source updates retain instance connections, while the installed agent
    // remains the single owner of permissions across every instance.
    const retainedAccess = defaults?.installation.package
      && address(defaults.installation.package) === address(selected.prepared.installation.package ?? null)
      && address(selected.prepared.installation.permissions) === address(defaults.installation.permissions)
      && address(selected.prepared.installation.connections ?? null) === address(selected.retained.installation.connections ?? null)
    if (!current?.available || !current.conversation || current.selection.preparation !== preparation && !retainedAccess)
      throw new Error('Select an available preparation of this same agent before updating the conversation')
    const conditions = ['selected.installations', 'installations', 'machine.components', 'machine.permissions']
      .map(namespace => ({namespace, version: state.version(namespace)}))
    if (resetState && !machine.supportsSourceUpdate(selected.target, true)) throw new Error('This conversation does not support a fresh state update')
    const request = {instanceId, executionId, preparation, ...(resetState ? {resetState: true as const} : {}), ...(input === undefined ? {} : {input})}
    // A successful idle handoff records the old segment's closure. That closure
    // must not invalidate a retry of the same review; every accepted operand,
    // call and message is still compared, including input arriving meanwhile.
    const {outcome: _outcome, waitingInput: _waiting, status: _status, ...accepted} = selected.previous
    const evidence = {previous: address(accepted), target: selected.target, permissions: selected.permissions, origin: selected.origin}
    return immutable({...request, target: selected.target, permissions: selected.permissions, origin: selected.origin,
      ...reviewUpdate({owner: 'execution', activation: 'continuation', machineId: machine.id, generation: machine.generation, conditions}, request, evidence)})
  }

  async updateContinuation(instanceId: string, executionId: string, preparation: string, review: string, resetState = false, input?: Json) {
    const selected = this.reviewContinuation(instanceId, executionId, preparation, resetState, input)
    requireUpdateReview(review, selected)
    return this.#machine.updateContinuation(executionId, selected.target, selected.permissions, selected.origin, this.#limits(), selected.update.conditions, resetState, input)
  }

  async #settings(instanceId: string) {
    this.instance(instanceId)
    return this.#machine.agentPermissions.read(instanceId)
  }

  async settings(instanceId: string): Promise<ConversationSettings> {
    const {applied, desired, selection, pending} = await this.#settings(instanceId)
    const installed = desired.installation
    let reason = desired.available ? undefined : desired.reason
    let permissions: CompositionRequirements['permissions'] = []
    try {permissions = (await this.#machine.inspectBundle(installed.package?.$ref ?? installed.composition.$ref, installed.connections)).permissions}
    catch (error) {
      if (!(error instanceof UnavailableBinding)) throw error
      reason ??= error.message
    }
    const instance = this.instance(instanceId)
    // Discovery lists currently eligible additions. A retained grant which is
    // no longer eligible must still be visible and removable by its owner.
    const choices = [...permissions]
    for (const id of installed.permissions) if (!choices.some(choice => choice.id === id)) {
      // A name grant need not be an executable dependency. Use the current
      // catalog for its display only when no retained definition was captured.
      const target = installed.bindings.find(target => target.id === id) ?? this.#machine.targets.find(target => target.id === id)
      choices.push({id, title: target?.definition.title ?? target?.definition.name ?? id,
        ...(target ? {presentation: preparedCallablePresentation(target, this.#machine.installations)} : {}),
        description: target?.definition.description ?? 'Retained Tool access', available: false,
        reason: 'This retained grant is outside the currently available preparation choices. You can remove it.'})
    }
    return immutable({instanceId, title: instance.title ?? instance.name, version: selection.version, preparation: desired.root, appliedPreparation: applied.root,
      permissions: installed.permissions, appliedPermissions: applied.installation.permissions,
      status: reason || !desired.available ? 'unavailable' : pending ? 'pending' : 'applied',
      ...(reason ? {reason} : {}), choices: choices.map(choice => {
        const selected = installed.bindings.find(target => target.id === choice.id)
        const active = applied.installation.bindings.find(target => target.id === choice.id)
        const captured = (target: Target) => ({version: target.version, ...(target.delegation ? {delegation: target.delegation} : {})})
        return {...choice, ...(selected ? {selected: captured(selected)} : {}), ...(active ? {applied: captured(active)} : {})}
      })})
  }

  // The user's explicit selection is the only desired state. Preparations keep
  // exact code, Tools and grants; Control owns when a new segment can accept it.
  async configure(instanceId: string, version: number, permissions: readonly string[], signal?: AbortSignal): Promise<ConversationSettings> {
    const requested = immutable(permissions), machine = this.#machine
    const {desired, selection} = await this.#settings(instanceId)
    if (selection.version !== version) throw new Error('Agent access changed; read the current choices before applying')
    const state = machine.state!, conditions = ['machine.permissions', 'machine.components']
      .map(namespace => ({namespace, version: state.version(namespace)}))
    const installed = desired.installation
    const root = await machine.prepare(await machine.export(installed.package?.$ref ?? installed.composition.$ref), requested, installed.connections)
    signal?.throwIfAborted()
    await machine.selectInstallation(selection.id, version, root, undefined, undefined, {conditions, related: []})
    await this.#applySettings(instanceId)
    return this.settings(instanceId)
  }

  async sendInput(instanceId: string, message: Message, limits: Limits, signal?: AbortSignal) {
    const held = immutable({message, limits}), machine = this.#machine
    validateMessage(held.message, false)
    this.instance(instanceId)
    // Receipt recovery has no implementation dependency. Control validates the
    // original bytes and provenance before considering current access or work.
    if (machine.queries.inputReceipt(instanceId, held.message.id))
      return machine.sendInstance(instanceId, held.message, held.limits, signal)
    validateLimits(held.limits, this.#clock.now())
    await this.#readyInstance(instanceId, signal)
    await this.#applySettings(instanceId)
    signal?.throwIfAborted()
    const permissions = machine.inspect(machine.queries.latest(instanceId)).permissions
    return machine.sendInstance(instanceId, held.message, held.limits, signal, {permissions, conditions: []})
  }

  async #readyInstance(instanceId: string, signal?: AbortSignal): Promise<void> {
    const machine = this.#machine
    this.instance(instanceId)
    const previous = machine.inspect(machine.queries.latest(instanceId)), origin = machine.executionOrigin(previous.id)
    const applied = retainedExports(machine.installations, {...previous, ...(origin === undefined ? {} : {origin})})[0]?.prepared
    const desired = machine.state && isObject(origin) && typeof origin.selection === 'string' && typeof origin.agent === 'string'
      ? (await machine.agentPermissions.read(instanceId)).desired : undefined
    const pending = new Set([applied, desired].flatMap(item => item?.preparing ? [item.root] : []))
    await Promise.all([...pending].map(root => machine.readyPreparation(root, signal)))
    signal?.throwIfAborted()
    // Current selection and authority are read again by settings and Control.
    // Waiting for a preparation neither pins a selection nor grants its Tools.
  }

  async applySettings(instanceId: string): Promise<boolean> {
    const machine = this.#machine
    const {previous, applied, desired, selection, pending, connectionsChanged} = await this.#settings(instanceId)
    if (!pending || !desired.available || previous.status === 'running') return false
    const installed = applied.installation
    const root = connectionsChanged ? desired.root : await machine.prepare(await machine.export(installed.package?.$ref ?? installed.composition.$ref),
      desired.installation.permissions, installed.connections)
    const selected = this.#continuation(instanceId, previous.id, root)
    await machine.updateContinuation(previous.id, selected.target, selected.permissions, selected.origin, this.#limits(),
      [{namespace: settingsNamespace, key: selection.id, version: selection.version}])
    return true
  }

  async #applySettings(instanceId: string): Promise<void> {
    try {await this.applySettings(instanceId)}
    catch (error) {
      // Input and another selection can win the transaction. The durable choice
      // remains pending, with compatibility failures projected by settings().
      if (!this.#machine.available) throw error
    }
  }

  async applySelectedSettings(): Promise<void> {
    const machine = this.#machine
    if (!machine.state) return
    let after = 0
    for (;;) {
      // A changed connection can leave a terminated segment unavailable too.
      // Those saved instances need the same handoff as currently idle ones.
      const page = machine.queries.list({roots: true, after, limit: 128})
      for (const view of page.items) if (this.#opened(machine.inspect(machine.queries.first(view.id))))
        await this.#applySettings(machine.queries.first(view.id))
      if (!page.more) return
      after = page.cursor
    }
  }
}
