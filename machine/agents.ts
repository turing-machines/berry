import type { Machine } from './machine.ts'
import type { Clock } from './control/clock.ts'
import { validateLimits, type Limits } from './control/limits.ts'
import type { ExecutionView } from './control/execution.ts'
import { address, encode, immutable, type Json } from './memory/value.ts'
import { isObject } from '../utils/object.ts'
import { reference } from './memory/memory.ts'
import type { AgentDeclaration } from './package.ts'
import {exportGrant, openingDeclaration, retainedExports, type Entry} from './installations.ts'
import {textEvidence} from './context/evidence.ts'
import {readContent} from './ports/content.ts'
import type {ExecutionQuery} from './control/executions.ts'
import {validateInput} from './control/tool-definition.ts'
import {validateMessage, type Message} from './ports/port.ts'
import {AgentPermissions} from './agent-permissions.ts'
import type {InstallationType} from './follow.ts'
import type {State, StateWrite} from './history/state.ts'

// How a session was opened, recorded in its primary thread's start receipt:
// the host's startup, an agent's default conversation, an explicit new session,
// work another session delegated to it, or a schedule.
export type SessionOpening = 'startup' | 'conversation' | 'session' | 'delegation' | 'schedule'
export const sessionOpening = (requestId: string | undefined): SessionOpening | undefined =>
  /^startup:\d+$/.test(requestId ?? '') ? 'startup'
    : /^(conversation|session|delegation|schedule):[a-f0-9]{64}$/.exec(requestId ?? '')?.[1] as SessionOpening | undefined
export const sessionRequest = (key: Json, opening: 'session' | 'delegation' = 'session') => `${opening}:${address(key).slice(7)}`

// One status rule for every thread, read from its latest execution: work in
// progress, waiting for input, or ended; ended work that can take input again
// waits too. A thread whose binding is unavailable has an unknown state.
export const threadStatus = (latest: ExecutionView & Readonly<{status: 'running' | 'idle' | string}>, available: boolean, continuable: boolean) =>
  !latest.outcome ? latest.status as 'running' | 'idle' : !available ? 'unknown' as const : continuable ? 'idle' as const : 'terminated' as const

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
      entries.set(agentId(selection.id, name), {...entry, ...agent, permissions: exportGrant(selected, entry, machine.targets), name, selection,
        origin: {preparation: reference(selected.root), agent: name, selection: selection.id}, available, acceptsEmptyInput,
        ...(preparing ? {preparing} : {}),
        ...(reason === undefined ? {} : {reason})})
    }
  }
  return entries
}

export type WorkScope = Readonly<{caller: ExecutionView; grants: readonly string[]; configured?: readonly Entry[] | undefined}>
// Work is accessible by its session: threads of one session share it, and
// another session is reached through its primary thread's agent.
export function canAccessExecution(machine: Machine, view: ExecutionView, scope: WorkScope): boolean {
  const session = machine.queries.session(view.id)
  if (session === machine.queries.session(scope.caller.id)) return true
  let root = machine.inspect(machine.queries.latest(session))
  for (;;) {
    const origin = machine.executionOrigin(root.id)
    const configured = scope.configured?.some(entry => scope.grants.includes(entry.target) && entry.target === root.target.id
      && root.permissions.every(permission => scope.grants.includes(permission) || entry.permissions.includes(permission)))
    if (!configured && !retainedExports(machine.installations, {...root, ...(origin === undefined ? {} : {origin})})
      .some(({prepared}) => prepared.installation.permissions.every(permission => scope.grants.includes(permission)))) return false
    // Context includes earlier public exchanges. Narrowing a later preparation
    // must not disclose the earlier session's more privileged history.
    if (!root.previousExecutionId) return true
    root = machine.inspect(root.previousExecutionId)
  }
}

export function executionAccess(machine: Machine, view: ExecutionView, scope: WorkScope): 'context' | 'metadata' | undefined {
  if (canAccessExecution(machine, view, scope)) return 'context'
  const root = machine.inspect(machine.queries.session(view.id)), origin = machine.executionOrigin(root.id)
  // A public declaration establishes observability, never conversation or
  // command authority. Technical roots cannot infer this role from their name.
  return retainedExports(machine.installations, {...root, ...(origin === undefined ? {} : {origin})})
    .some(item => item.agent !== undefined) ? 'metadata' : undefined
}

// Message content reads as the text of its parts, as a person or a model reads
// it, never as its envelope; any other value reads as its JSON.
export function executionEvidence(value: Json, limit = 1024) {
  const evidence = textEvidence(value)
  let content = false
  try {content = !!readContent(value)} catch { /* Application data may have a field named parts. */ }
  const text = content ? (evidence as {parts: readonly {text: string}[]}).parts.map(part => part.text).join('\n') : encode(evidence)
  const preview = new TextDecoder().decode(new TextEncoder().encode(text.slice(0, limit)).subarray(0, limit), {stream: true})
  return {value: reference(address(value)), preview, truncated: preview.length < text.length}
}

// Work context comes from accepted input/output and exact opening provenance.
// A new selection cannot relabel old work; private child traces stay private.
export async function describeExecution(machine: Machine, view: ExecutionView,
  options: Readonly<{context?: boolean; configured?: readonly Entry[] | undefined; access?: 'context' | 'metadata'}> = {}) {
  const {configured, access = 'context'} = options, context = options.context !== false && access === 'context'
  const thread = machine.queries.thread(view.id), session = machine.queries.session(view.id), activity = machine.queries.activity(view.id)
  const input = view.parentCallId === null ? activity.input : view.input
  const root = machine.inspect(session), origin = machine.executionOrigin(root.id)
  const retained = retainedExports(machine.installations, {...root, ...(origin === undefined ? {} : {origin})})[0]
  const agent = retained?.agent
  const recent = context ? machine.queries.recentMessages(view.id) : []
  const calls = [...view.calls.filter(call => !call.outcome), ...view.calls.filter(call => call.outcome).reverse()]
  return {executionId: view.id, thread, session, ...(thread === session ? {} : {parentThreadId: machine.inspect(thread).parentThreadId}),
    rootExecutionId: view.rootId, parentCallId: view.parentCallId,
    parentExecutionId:view.parentCallId===null?null:machine.queries.owner(view.parentCallId)??null,
    target: view.target.id, description: view.target.definition.description,
    status: view.parentCallId === null ? threadStatus(machine.inspect(view.id), machine.hasTarget(view.target), machine.hasTarget(view.target) && machine.canResume(view.id))
      : machine.inspect(view.id).status,
    waitingInput: view.waitingInput, ...(view.closed ? {closed: true} : {}),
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
    // Work is listed by session; a session's threads are read through it.
    if (machine.queries.thread(view.id) !== machine.queries.session(view.id)) continue
    const access = executionAccess(machine, view, scope)
    if (access) items.push(await describeExecution(machine, view, {context, configured: scope.configured, access}))
  }
  return {...page, items,
    scope: 'Public agent activity and accessible work, in bounded reverse admission order. Metadata-only items omit requests, messages and results and cannot be commanded. Call lists prefer open calls and may be incomplete. Private technical roots are excluded.',
    caller: {execution: scope.caller.id, thread: machine.queries.thread(scope.caller.id), session: machine.queries.session(scope.caller.id), target: machine.inspect(scope.caller.rootId).target.id}}
}
export type Configuration = Readonly<{
  entry?: PublicEntry | undefined
  entrySelection?: Readonly<{id: string; agent?: string}> | undefined
  startup?: true | undefined
  limits: Omit<Limits, 'deadline'> & Readonly<{ timeout: number }>
  executionId?: string
}>
// The installed app's own package for a selection it ships or publishes, who
// installed that selection, and the grants the app gives its agents. Undefined
// for a package the app neither ships nor publishes; a package the app cannot
// supply throws with its reason.
export type Distribution = (id: string) => Promise<Readonly<{type: InstallationType; bytes: Uint8Array; grants: readonly string[]}> | undefined>
type Shipped = NonNullable<Awaited<ReturnType<Distribution>>> & Readonly<{root: string}>
type Renewal = Readonly<{attempt: string; preparation: string; reason?: string}>
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

// The package the app last applied to each selection of a package it ships or
// publishes. The host writes it with the selection at a machine's first opening;
// renewal writes it with each move.
export async function declaredInstallations(state: State): Promise<Readonly<{version: number; installations: Readonly<Record<string, string>>}>> {
  const held = await state.get('machine.configuration', 'installations.declared'), value = held.value as {installations?: unknown} | undefined
  if (held.version && (!isObject(value) || !isObject(value.installations) || Object.values(value.installations).some(root => typeof root !== 'string')))
    throw new Error('Invalid retained declared installations')
  return {version: held.version, installations: held.version ? value!.installations as Record<string, string> : {}}
}
export const declaredInstallationsWrite = (version: number, installations: Readonly<Record<string, string>>): StateWrite =>
  ({namespace: 'machine.configuration', key: 'installations.declared', version, value: {installations: {...installations}}})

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

// Public exports, sessions and their threads are projections, not another
// registry. A thread is its first root plus its explicit continuations; a
// session is its primary thread and the threads spawned inside it.
export class Agents {
  readonly #machine: Machine
  readonly #clock: Clock
  readonly #configuration: Configuration
  #installations: Machine['installations'] | undefined
  #selections: Machine['selections'] | undefined
  #entries: ReadonlyMap<string, ListedEntry> = new Map()
  #startupRevision = -1
  #startupId: string | undefined
  readonly #renewals = new Map<string, Renewal>()
  readonly #distribution: Distribution | undefined
  readonly #shipped = new Map<string, Promise<Shipped | undefined>>()

  constructor(machine: Machine, configuration: Configuration, clock: Clock, distribution?: Distribution) {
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
    this.#distribution = distribution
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
      // A configured export names the permissions its preparation records.
      ? entry.target === configured!.target && address(this.#machine.installations.find(item => item.root === entry.selection.preparation)
        ?.installation.exports.find(item => item.name === entry.entry)?.permissions ?? null) === address(configured!.permissions)
      : isObject(origin) && isObject(entry.origin) && entry.origin.selection === origin.selection && entry.name === origin.agent)
    return candidates.length === 1 ? candidates[0]![0] : undefined
  }

  get home() {
    if (!this.#configuration.startup && !this.#configuration.executionId) return undefined
    const executionId = this.#startup()
    const sessionId = executionId === undefined ? undefined : this.#machine.queries.first(executionId)
    const origin = sessionId === undefined ? undefined : this.#machine.inspect(sessionId).origin
    const selected = this.#configuration.entrySelection
    const pending = selected && this.pending().find(item => item.id === selected.id)?.agents
    const publicId = isObject(origin) && typeof origin.selection === 'string' && typeof origin.agent === 'string'
      ? agentId(origin.selection, origin.agent) : this.entry ?? (selected?.agent ? agentId(selected.id, selected.agent)
        : pending?.length === 1 ? pending[0]!.id : undefined)
    return { ...(publicId === undefined ? {} : {agentId: publicId}),
      ...(this.#configuration.entrySelection ? {installation: this.#configuration.entrySelection.id} : {}),
      ...(sessionId === undefined ? {} : {sessionId}) }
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
      const executionId = this.current(id), renewal = entry.selection && this.#renewals.get(entry.selection.id)
      // A failed renewal is shown with the agent, beside its preparation's own reason.
      const reason = [entry.reason, renewal?.preparation === entry.selection?.preparation ? renewal?.reason : undefined].filter(Boolean).join('. ')
      return { id, target: entry.target, name: entry.name, title: entry.title, description: entry.description,
        ...(entry.welcome === undefined ? {} : {welcome: entry.welcome}), ...(entry.icons === undefined ? {} : {icons: entry.icons}),
        ...(entry.selection ? {selection: entry.selection} : {}),
        available: entry.available, ...(reason ? {reason} : {}),
        ...(entry.preparing ? {preparing: entry.preparing} : {}),
        ...(!entry.conversation ? {acceptsEmptyInput: entry.acceptsEmptyInput} : {}),
        conversation: entry.conversation === true, ...(executionId ? { executionId, sessionId: this.#machine.queries.first(executionId) } : {}) }
    })
  }

  pending() {
    return this.#machine.pendingInstallations.map(({selection, agents, reason}) => ({id: selection.id, version: selection.version, reason,
      agents: Object.entries(agents).map(([name, declaration]) => ({id: agentId(selection.id, name), name,
        title: declaration.title, description: declaration.description, ...(declaration.icons === undefined ? {} : {icons: declaration.icons})}))}))
  }

  // A public session is a primary thread opened through a recorded public
  // opening. Threads spawned inside it belong to it and are not sessions.
  #opened(execution: ExecutionView): SessionOpening | undefined {
    if (execution.parentCallId !== null || execution.previousExecutionId !== undefined || execution.parentThreadId !== undefined) return undefined
    const startup = this.#configuration.executionId
    // The accepted opening survives a missing or removed startup selection.
    // The current host pointer is not the owner of retained work membership.
    if (startup !== undefined && this.#machine.queries.first(startup) === execution.id) return 'startup'
    const opening = sessionOpening(execution.requestId)
    return opening === 'schedule' && !retainedExports(this.#machine.installations, execution).some(item => item.agent !== undefined) ? undefined : opening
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
      // Its recorded grant is then also the only evidence of its authority:
      // another preparation exporting the same target cannot widen it.
      const definition = agent ? {name: agent.id, title: agent.title, description: agent.description,
        ...(agent.welcome === undefined ? {} : {welcome: agent.welcome})} : initial.target.definition
      return {...entry, ...definition, permissions: origin === undefined ? initial.permissions : exportGrant(prepared, entry, this.#machine.targets),
        welcome: agent?.welcome, icons: agent?.icons, available: prepared.available,
        ...(prepared.preparing ? {preparing: prepared.preparing} : {}),
        ...(prepared.reason === undefined ? {} : {reason: prepared.reason})}
    }
    if (origin !== undefined) {
      // Provenance still says what the session is, such as a conversation,
      // when its exact binding or grant is no longer supplied. It lends no
      // grant: a conversation continues by following its agent.
      const declared = openingDeclaration(this.#machine.installations, origin)
      if (!declared) return
      const {entry, agent} = declared
      return {...entry, name: agent.id, title: agent.title, description: agent.description, permissions: [],
        welcome: agent.welcome, icons: agent.icons, available: false}
    }
    const configured = this.#configuration.entry?.target === target ? this.#configuration.entry : undefined
    return configured ? {...configured, permissions: initial.permissions, ...initial.target.definition,
      welcome: undefined, icons: undefined, available: this.#machine.hasTarget(initial.target)} : undefined
  }

  session(id: string) {
    const initial = this.#machine.inspect(id), opening = this.#opened(initial)
    if (!opening) throw new Error('Unknown public session')
    const execution = this.#machine.inspect(this.#machine.queries.latest(id))
    const entry = this.#retained(execution)
    const definition: Pick<AgentDeclaration, 'description' | 'welcome'> & {name: string; title?: string} = entry ?? initial.target.definition
    const origin = initial.origin
    const publicId = entry && isObject(origin) && typeof origin.selection === 'string' && typeof origin.agent === 'string'
      ? agentId(origin.selection, origin.agent) : undefined
    // A conversation belongs to its agent: when its own recorded program is no
    // longer supplied, its next input continues it on the agent's current one.
    const agent = entry?.conversation && publicId !== undefined ? this.#public().get(publicId) : undefined
    const follows = !execution.closed && entry?.available !== true && agent?.available === true
    const available = entry?.available === true || follows
    const preparing = entry?.available !== true && (agent ? agent.preparing === true : !!entry && 'preparing' in entry && entry.preparing === true)
    const continuable = available && (follows || this.#machine.canResume(execution.id))
    const unavailable = (agent ? agent.reason : entry && 'reason' in entry ? entry.reason : undefined)
      ?? (entry?.conversation && !agent ? 'This agent is no longer installed' : 'Recorded agent binding is unavailable')
    // Other open work is not ended by its missing binding; it continues once
    // the same binding is available again, or after it is closed.
    const reason = preparing ? undefined : !available ? execution.outcome || agent || entry?.conversation && publicId !== undefined ? unavailable : 'Open work waits until its recorded binding is available again: ' + unavailable
      : execution.outcome && !continuable ? 'This session has ended' : undefined
    const activity = this.#machine.queries.activity(id)
    return immutable({ id, target: initial.target.id, name: definition.name, description: definition.description,
      ...(publicId === undefined ? {} : {agentId: publicId}),
      ...(definition.title === undefined ? {} : {title: definition.title}),
      ...(entry?.welcome === undefined ? {} : {welcome: entry.welcome}), ...(entry?.icons === undefined ? {} : {icons: entry.icons}),
      executionId: execution.id, conversation: entry?.conversation === true,
      ...(preparing ? {preparing: true as const} : {}),
      ...(reason === undefined ? {} : {reason}),
      startedAt: activity.startedAt, updatedAt: activity.updatedAt, revision: activity.revision, opening,
      acceptsInput: available && (execution.outcome ? continuable : execution.target.port?.input === true),
      available, status: threadStatus(execution, available, continuable), outcome: execution.outcome, waitingInput: execution.waitingInput,
      ...(execution.closed ? {closed: true as const} : {}) })
  }

  // A thread of a public session. The primary thread is the session itself;
  // a spawned thread continues on its own binding, never following an agent.
  thread(id: string) {
    const machine = this.#machine, initial = machine.inspect(id)
    if (machine.queries.thread(id) !== id) throw new Error('Unknown thread')
    if (initial.parentThreadId === undefined) return {...this.session(id), sessionId: id}
    const sessionId = machine.queries.session(id), session = this.session(sessionId)
    const execution = machine.inspect(machine.queries.latest(id)), activity = machine.queries.activity(id)
    const available = machine.hasTarget(execution.target), continuable = available && machine.canResume(execution.id)
    const reason = execution.closed ? 'This thread is closed' : !available ? 'Recorded binding is unavailable'
      : execution.outcome && !continuable ? 'This thread has ended' : undefined
    return immutable({id, sessionId, parentThreadId: initial.parentThreadId, target: initial.target.id, ...(reason === undefined ? {} : {reason}),
      name: session.name, ...(session.title === undefined ? {} : {title: session.title}), description: session.description,
      ...(session.agentId === undefined ? {} : {agentId: session.agentId}), ...(session.icons === undefined ? {} : {icons: session.icons}),
      executionId: execution.id, conversation: !!execution.target.port?.output,
      startedAt: activity.startedAt, updatedAt: activity.updatedAt, revision: activity.revision,
      acceptsInput: available && (execution.outcome ? continuable : execution.target.port?.input === true),
      available, status: threadStatus(execution, available, continuable), outcome: execution.outcome, waitingInput: execution.waitingInput,
      ...(execution.closed ? {closed: true as const} : {}) })
  }

  async #preview(id: string) {
    const input = this.#machine.queries.activity(id).input
    if (input === null) return ''
    // History owns bounded value caching; the projection retains no growing
    // inventory of every input ever visited in the work list.
    const value = await this.#machine.value(input)
    const brief = (text: string) => text.slice(0, 512).replace(/\s+/g, ' ').trim().slice(0, 200)
    if (typeof value === 'string') return brief(value)
    if (isObject(value) && Array.isArray(value.parts)) return brief(value.parts.slice(0, 8).map(part => isObject(part)
      ? typeof part.text === 'string' ? brief(part.text)
        : typeof part.mediaType === 'string' ? `[${brief(typeof part.filename === 'string' ? part.filename : part.mediaType)}]` : ''
      : '').filter(Boolean).join(' '))
    // Structured input is opaque application data. Do not stringify media
    // bytes or guess a task title from arbitrary nested fields; it has no
    // textual preview, so clients name the work by its agent.
    return Array.isArray(value) || isObject(value) ? '' : String(value)
  }

  async describe(id: string) {
    const thread = this.thread(id)
    return {...thread, outcome: thread.outcome ? await this.#machine.outcome(thread.outcome) : null, preview: await this.#preview(id),
      // A session lists all of its threads; a thread, those it spawned.
      threads: await Promise.all(this.#machine.queries.threads(thread.sessionId).filter(item => item !== id
        && (thread.sessionId === id || this.#machine.inspect(item).parentThreadId === id)).map(async item => {
        const child = this.thread(item)
        return {...child, outcome: child.outcome ? await this.#machine.outcome(child.outcome) : null, preview: await this.#preview(item)}
      }))}
  }

  async sessions(after = 0, limit = 64, target?: string) {
    const page = this.#machine.queries.list({ roots: true, after, limit, ...(target === undefined ? {} : { target }) })
    return { ...page, items: await Promise.all(page.items.filter(execution => this.#opened(execution))
      .map(execution => this.describe(execution.id))) }
  }

  async history(id: string, options: Parameters<Machine['queries']['messages']>[1] = {}, pending?: string) {
    this.thread(id)
    const execution = await this.#machine.status(this.#machine.queries.latest(id))
    const page = await this.#machine.queries.messages(id, options)
    return {...page, execution,
      ...(pending === undefined ? {} : {receipt: this.#machine.queries.inputReceipt(id, pending)})}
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

  // The default conversation-opening policy reuses one session. Explicit
  // session creation below is independent of this UI policy and of interfaces.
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
    if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(requestId)) throw new Error('Invalid session request ID')
    const request = sessionRequest([target, requestId])
    const accepted = this.#machine.queries.request(request)
    if (accepted !== undefined) {
      const initial = this.#machine.inspect(this.#machine.queries.first(accepted))
      if (initial.input !== (input === undefined ? null : address(input))) throw new Error('Session request ID was already used with different input')
      return initial.id
    }
    const entry = await this.#accepted(target, signal)
    return this.#machine.start(entry.target, input, entry.permissions, this.#limits(), request, entry.origin, signal)
  }
  startEntry(input: Json | undefined, requestId: string, signal?: AbortSignal): Promise<string> {
    if (!this.entry) throw new Error('No default entry is selected; invoke an explicit prepared export')
    return this.start(this.entry, input, requestId, signal)
  }
  // The successor of a conversation's last segment on its agent's current
  // preparation and grant. A program that accepts the retained state carries
  // it; one that supports only a fresh start keeps the conversation's history
  // and begins its state again.
  #continuation(sessionId: string, executionId: string, preparation: string) {
    const machine = this.#machine, state = machine.state
    this.session(sessionId)
    const previous = machine.inspect(executionId), initial = machine.inspect(sessionId)
    if (!state || machine.queries.first(executionId) !== sessionId || !previous.outcome && previous.status !== 'idle'
      || previous.parentCallId !== null || !previous.target.port?.input) throw new Error('Stop the current response before this conversation continues')
    const origin = initial.origin
    if (!isObject(origin) || typeof origin.selection !== 'string' || typeof origin.agent !== 'string') throw new Error('Conversation has no retained public agent identity')
    const after = machine.installations.find(item => item.root === preparation)
    if (!after?.available) throw new Error('Conversation preparation is unavailable')
    const agent = Object.hasOwn(after.agents, origin.agent) ? after.agents[origin.agent] : undefined
    const entry = agent && after.installation.exports.find(item => item.name === agent.entry)
    if (!entry?.conversation) throw new Error('Preparation does not expose the original conversational agent')
    const target = after.installation.bindings.find(item => item.id === entry.target)!
    if (!machine.hasTarget(target) || !target.port?.input) throw new Error('The agent\'s current conversation is unavailable')
    // The same authored code keeps its state through changed connections and
    // grants; changed code carries it where the new program accepts it.
    const inherited = machine.executionOrigin(previous.id)
    const before = inherited === undefined ? undefined : openingDeclaration(machine.installations, inherited)?.prepared
    const carried = before !== undefined && address(before.installation.composition) === address(after.installation.composition)
      || address(target) === address(previous.target) || machine.supportsSourceUpdate(target)
    if (!carried && !machine.supportsSourceUpdate(target, true)) throw new Error('This conversation cannot continue on its agent\'s current program')
    const next = machine.queries.latest(sessionId)
    if (next !== executionId && machine.inspect(next).previousExecutionId !== executionId) throw new Error('Conversation advanced; continue from its latest execution')
    return {previous, target, fresh: !carried, permissions: exportGrant(after, entry, machine.targets),
      origin: {preparation: reference(preparation), agent: origin.agent, selection: origin.selection}}
  }

  // A conversation belongs to its agent. At an idle boundary it continues on
  // the agent's currently selected preparation and that export's grant, once
  // either differs from its last segment: a new release, changed access or a
  // program the machine no longer supplies. Running work keeps the grant and
  // program it was admitted with until it ends.
  async follow(sessionId: string): Promise<boolean> {
    const machine = this.#machine
    const owned = await machine.agentPermissions.read(sessionId)
    if (!owned) return false
    const {previous, desired, selection, agent} = owned
    if (!desired.available || previous.status === 'running' || previous.closed) return false
    const origin = machine.executionOrigin(previous.id)
    const current = retainedExports(machine.installations, {...previous, ...(origin === undefined ? {} : {origin})})[0]?.prepared
    const entry = desired.installation.exports.find(item => item.name === desired.agents[agent]!.entry)
    if (current?.root === desired.root && entry && address([...previous.permissions].sort()) === address(exportGrant(desired, entry, machine.targets))) return false
    const selected = this.#continuation(sessionId, previous.id, desired.root)
    await machine.updateContinuation(previous.id, selected.target, selected.permissions, selected.origin, this.#limits(),
      [{namespace: settingsNamespace, key: selection.id, version: selection.version}], selected.fresh)
    return true
  }

  async #follow(sessionId: string): Promise<void> {
    try {await this.follow(sessionId)}
    catch (error) {
      // Input and another selection can win the transaction; the next idle
      // boundary follows again. A closing machine stops here.
      if (!this.#machine.available) throw error
    }
  }

  // Input to a thread of a public session. A session's primary thread first
  // follows its agent at this idle boundary; a spawned thread keeps its own.
  async send(threadId: string, message: Message, limits: Limits, signal?: AbortSignal) {
    const held = immutable({message, limits}), machine = this.#machine
    validateMessage(held.message, false)
    const thread = this.thread(threadId)
    // Receipt recovery has no implementation dependency. Control validates the
    // original bytes and provenance before considering current access or work.
    if (machine.queries.inputReceipt(threadId, held.message.id))
      return machine.sendThread(threadId, held.message, held.limits, signal)
    validateLimits(held.limits, this.#clock.now())
    if (thread.sessionId === threadId) {
      await this.#readySession(threadId, signal)
      await this.#follow(threadId)
    }
    signal?.throwIfAborted()
    const permissions = machine.inspect(machine.queries.latest(threadId)).permissions
    return machine.sendThread(threadId, held.message, held.limits, signal, {permissions, conditions: []})
  }

  async #readySession(sessionId: string, signal?: AbortSignal): Promise<void> {
    const machine = this.#machine
    this.session(sessionId)
    const previous = machine.inspect(machine.queries.latest(sessionId)), origin = machine.executionOrigin(previous.id)
    const applied = retainedExports(machine.installations, {...previous, ...(origin === undefined ? {} : {origin})})[0]?.prepared
    const desired = (await machine.agentPermissions.read(sessionId))?.desired
    const pending = new Set([applied, desired].flatMap(item => item?.preparing ? [item.root] : []))
    await Promise.all([...pending].map(root => machine.readyPreparation(root, signal)))
    signal?.throwIfAborted()
    // Current selection and authority are read again by settings and Control.
    // Waiting for a preparation neither pins a selection nor grants its Tools.
  }

  // A selected agent runs what its source supplies now. An agent of a package
  // the app ships or publishes follows the app's package while it is still on
  // the one the app last applied; a package the person chose stays theirs. A
  // system agent takes what the app's package requires within the app's
  // grants, and a user agent moves only within the grants the person gave it.
  // Any other agent is prepared again from its own package when this machine
  // no longer supplies its preparation, such as after a Tool it uses changed.
  // A removal stays, and only an available preparation is selected, so a move
  // never leaves an agent worse off. Each attempt is made once per supplied
  // set; one that fails keeps its reason, shown with the agent and returned.
  async renewSelections(): Promise<readonly Readonly<{id: string; reason: string}>[]> {
    const machine = this.#machine, state = machine.state!, supplied = machine.targets.map(target => target.id + '@' + target.version).join('\n')
    let held = await declaredInstallations(state)
    const applied: Record<string, string> = {...held.installations}
    const record = (installations: Record<string, string>) => declaredInstallationsWrite(held.version, installations)
    let settled = false
    for (const selection of machine.selections) {
      const prepared = selection.preparation === undefined ? undefined : machine.installations.find(item => item.root === selection.preparation)
      if (!prepared || prepared.preparing) continue
      let shipped: Shipped | undefined
      try {shipped = await this.#package(selection.id)}
      catch (error) {
        this.#renewals.set(selection.id, {attempt: address([selection.preparation!, 'package']), preparation: selection.preparation!,
          reason: `The app's package could not be supplied: ${message(error)}`})
        continue
      }
      // The person's own package stays theirs; it renews as any other agent's.
      const own = shipped && (applied[selection.id] === undefined || applied[selection.id] === selection.root || shipped.root === selection.root) ? shipped : undefined
      if (own?.root === selection.root && applied[selection.id] !== own.root) {applied[selection.id] = own.root; settled = true}
      const follows = own !== undefined && own.root !== selection.root
      if (prepared.available && !follows) {this.#renewals.delete(selection.id); continue}
      const attempt = address([selection.preparation!, supplied, follows ? own.root : null])
      if (this.#renewals.get(selection.id)?.attempt === attempt) continue
      try {
        const {installation} = prepared
        let permissions = installation.permissions
        if (follows) {
          const required = (await machine.inspectBundle(own.root)).permissions.filter(choice => !choice.optional).map(choice => choice.id)
          const asked = required.filter(id => !permissions.includes(id) && (own.type === 'user' || own.grants.includes(id)))
          if (own.type === 'user' && asked.length) throw new Error('Its newer package asks for permissions you have not granted: ' + asked.join(', '))
          permissions = [...permissions, ...asked]
        }
        const root = await machine.prepare(follows ? own.bytes : await machine.export(installation.package?.$ref ?? installation.composition.$ref),
          permissions, installation.connections)
        if (root !== selection.preparation) {
          const candidate = machine.installations.find(item => item.root === root)
          if (!candidate?.available) throw new Error(candidate?.reason ?? 'Its new preparation is not available')
          await machine.selectInstallation(selection.id, selection.version, root, undefined, undefined,
            follows ? {conditions: [], related: [record({...applied, [selection.id]: own.root})]} : undefined)
          if (follows) {applied[selection.id] = own.root; held = await declaredInstallations(state)}
        }
        this.#renewals.set(selection.id, {attempt, preparation: root})
      } catch (error) {
        // A concurrent selection wins and is renewed on its own turn.
        if (!machine.available) throw error
        this.#renewals.set(selection.id, {attempt, preparation: selection.preparation!,
          reason: `${follows ? "Updating it to the app's package" : 'Preparing it again'} failed: ${message(error)}`})
      }
    }
    if (settled) await state.setBatch([record(applied)])
    return machine.selections.flatMap(({id, preparation}) => {
      const renewal = this.#renewals.get(id)
      return renewal?.reason !== undefined && renewal.preparation === preparation ? [{id, reason: renewal.reason}] : []
    })
  }

  // The app's package is admitted once per opening; its source does not change
  // while the app runs.
  #package(id: string): Promise<Shipped | undefined> | undefined {
    if (!this.#distribution) return undefined
    let shipped = this.#shipped.get(id)
    if (!shipped) this.#shipped.set(id, shipped = this.#distribution(id)
      .then(async item => item && {...item, root: await this.#machine.admit(item.bytes)}))
    return shipped
  }

  // Every opened session follows its agent when the machine opens or a
  // selection changes, so none waits for input to move to its current program:
  // input from endpoints and schedules reaches a session without Agents.send.
  // A session follows once, not once per continuation or thread.
  async followSelections(): Promise<void> {
    const machine = this.#machine
    if (!machine.state) return
    let after = 0
    for (;;) {
      const page = machine.queries.list({roots: true, after, limit: 128})
      for (const view of page.items) if (machine.queries.session(view.id) === view.id && this.#opened(view)) await this.#follow(view.id)
      if (!page.more) return
      after = page.cursor
    }
  }
}
