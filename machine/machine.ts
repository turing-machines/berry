import { Control, ThreadInputRefusal } from './control/control.ts'
import {address, immutable, type Json} from './memory/value.ts'
import type { Limits } from './control/limits.ts'
import type { Transaction } from './history/history.ts'
import type {Target} from './control/call.ts'
import type {Binding} from './control/step.ts'
import type { Message } from './ports/port.ts'
import type { Installations, InstallationChange, InstallationConnections } from './installations.ts'
import type { BundleLimits } from './memory/bundle.ts'
import { executionStatus, type ExecutionView } from './control/execution.ts'
import type { State, StateCondition, StateWrite } from './history/state.ts'
import { tokenUsage } from './models/usage.ts'
import { isObject } from '../utils/object.ts'
import {AgentPermissions} from './agent-permissions.ts'
import {textEvidence} from './context/evidence.ts'
import {outstandingReceipts} from './usage.ts'

const noInstallations = Object.freeze([])

export class Machine {
  readonly #control: Control
  readonly #installations: Installations | undefined
  readonly state: State | undefined
  readonly agentPermissions: AgentPermissions
  constructor(control: Control, installations?: Installations, state?: State) {
    this.#control = control; this.#installations = installations; this.state = state
    this.agentPermissions = new AgentPermissions({state, installations: () => this.installations,
      latest: id => this.inspect(this.queries.latest(id)), origin: id => this.executionOrigin(id)})
  }
  get id(): string { return this.#control.machineId }
  get available(): boolean { return this.#control.available }
  get quiescing(): boolean {return this.#control.quiescing}
  get revision(): number { return this.#control.revision }
  get generation(): number { return this.#control.generation }
  replacement(...args: Parameters<Control['replacement']>) {return this.#control.replacement(...args)}
  get executions() { return this.#control.executions }
  get queries() { return this.#control.queries }
  // Public observation adds model accounting without teaching Control model
  // response formats or exposing native continuation and private reasoning.
  async observe(id: string, options: Parameters<Control['queries']['observe']>[1] & Readonly<{evidence?: boolean}>) {
    const view = await this.queries.observe(id, options)
    const evidence = (value: Json) => options.evidence === true ? textEvidence(value) : value
    return {...view,
      ...(view.input === undefined ? {} : {input: evidence(view.input)}),
      ...(view.outcome ? {outcome: {...view.outcome, content: evidence(view.outcome.content)}} : {}),
      ...(view.output === undefined ? {} : {output: evidence(view.output)}),
      calls: await Promise.all(view.calls.map(async call => {
      const retained = this.inspect(call.executionId).calls.find(item => item.id === call.id)?.outcome
      const result = retained && call.kind === 'tool' && retained.status === 'completed' ? await this.outcome(retained) : null
      const usage = call.kind === 'tool' && call.status === 'completed' && result?.status === 'completed'
        && isObject(result.content) ? tokenUsage(result.content.usage) : undefined
      return {...call, ...(usage ? {usage} : {}),
        ...(call.args === undefined ? {} : {args: evidence(call.args)}),
        ...(call.outcome ? {outcome: {...call.outcome, content: evidence(call.outcome.content)}} : {}),
        ...(call.progress ? {progress: {...call.progress, content: evidence(call.progress.content)}} : {})}
    }))}
  }
  watch(notify: (error?: Error) => void): () => void {
    const control = this.#control.watch(notify), installations = this.#installations?.watch(notify)
    return () => {control(); installations?.()}
  }
  get targets() { return this.#control.targets }
  supply(bindings: readonly Binding[]): void {this.#control.supply(bindings)}
  hasTarget(target: Target): boolean { return this.#control.hasTarget(target) }
  supportsSourceUpdate(target: Target, fresh = false): boolean { return this.#control.supportsSourceUpdate(target, fresh) }
  tools(target: Target): readonly string[] | undefined { return this.#control.tools(target) }
  get unresolvedCalls() { return this.#control.unresolvedCalls }
  start(target: string, input: Json | undefined, permissions: readonly string[], limits: Limits, requestId?: string, origin?: Json, signal?: AbortSignal): Promise<string> {
    const held = immutable({permissions, ...(origin === undefined ? {} : {origin})})
    return this.#control.start(target, input, held.permissions, limits, requestId, held.origin, {...(signal ? {signal} : {}),
      check: transaction => this.#admit(transaction, held.origin, held.permissions)})
  }
  // A thread spawned by an execution in its own thread's session; see Control.spawn.
  spawn(caller: string, requestId: string, signal?: AbortSignal): Promise<string> {
    return this.#control.spawn(caller, requestId, {...(signal ? {signal} : {}), check: (transaction, permissions) => this.#admit(transaction, undefined, permissions)})
  }
  async #admit(transaction: Transaction, origin: Json | undefined, permissions: readonly string[]): Promise<void> {
    const admission = await this.agentPermissions.opening(origin, permissions)
    if (admission.refusal) throw new Error(admission.refusal)
    if (admission.conditions.length) this.state!.assertConditions(transaction, admission.conditions)
  }
  run(id: string, signal?: AbortSignal) { return this.#control.run(id, signal) }
  cancel(id: string): Promise<void> { return this.#control.cancel(id) }
  interrupt(id: string): Promise<void> { return this.#control.interrupt(id) }
  closeThread(id: string): Promise<void> { return this.#control.closeThread(id) }
  cancelCall(id: string): Promise<void> { return this.#control.cancelCall(id) }
  canResume(id: string): boolean { return this.#control.canResume(id) }
  reconcile(callId: string, reason: string): Promise<void> { return this.#control.reconcile(callId, reason) }
  resume(id: string, limits: Limits, permissions?: readonly string[]): Promise<string> { return this.#control.resume(id, limits, permissions) }
  updateContinuation(id: string, target: Target, permissions: readonly string[], origin: Json, limits: Limits, conditions: readonly StateCondition[], resetState = false, input?: Json) {
    const state = this.state
    if (!state) throw new Error('Conversation updates require persistent State')
    const checked = immutable(conditions)
    return this.#control.resume(id, limits, permissions, {target, origin, expected: address(this.#control.view(id)), ...(resetState ? {resetState: true as const} : {}),
      ...(input === undefined ? {} : {input}),
      check: transaction => state.assertConditions(transaction, checked)})
  }
  executionOrigin(id: string): Json | undefined {
    let current = this.inspect(id)
    while (current.origin === undefined && current.previousExecutionId !== undefined) current = this.inspect(current.previousExecutionId)
    return current.origin
  }
  send(id: string, message: Message): Promise<number> { return this.#control.send(id, message) }
  sendThread(id: string, message: Message | readonly Message[], limits: Limits, signal?: AbortSignal,
    admission?: Readonly<{permissions: readonly string[]; conditions: readonly StateCondition[]; refusal?: string; target?: Target; idle?: boolean}>) {
    const held = admission && immutable(admission)
    const intent = immutable({message, limits})
    return this.#control.sendThread(id, intent.message, intent.limits, signal, {...(held ? {permissions: held.permissions,
      ...(held.target ? {target: held.target} : {}), ...(held.idle === undefined ? {} : {idle: held.idle})} : {}),
      check: async transaction => {
        // Control recovers an original receipt first. Only genuinely new input
        // reads current permission intent, under the same admission transaction.
        const configured = await this.agentPermissions.admission(id)
        const refusal = held?.refusal ?? configured.refusal
        if (refusal) throw new ThreadInputRefusal(refusal)
        const conditions = [...held?.conditions ?? [], ...configured.conditions]
        if (!conditions.length) return
        if (!this.state) throw new Error('Conversation settings require persistent State')
        this.state.assertConditions(transaction, conditions)
      }})
  }
  sendBatch(id: string, messages: readonly Message[]): Promise<readonly number[]> { return this.#control.sendBatch(id, messages) }
  read(id: string, after = 0, limit = 64) { return this.#control.read(id, after, limit) }
  subscribe(id: string, options: Readonly<{ signal: AbortSignal; after?: number; limit?: number }>) {
    return this.#control.subscribe(id, options)
  }
  inspect(id: string): ExecutionView & Readonly<{status: ReturnType<typeof executionStatus>}>
  inspect(id: string, revision: number): Promise<ExecutionView & Readonly<{status: ReturnType<typeof executionStatus>}>>
  inspect(id: string, revision?: number) {
    const observe = (view: ExecutionView) => Object.freeze({...view, status: executionStatus(view)})
    return revision === undefined ? observe(this.#control.view(id)) : this.#control.view(id, revision).then(observe)
  }
  async status(id: string) {
    const view = this.inspect(id)
    return {id: view.id, threadId: this.queries.thread(id), sessionId: this.queries.session(id), status: view.status, ...(view.closed ? {closed: true as const} : {}),
      outcome: view.outcome ? await this.outcome(view.outcome) : null, waitingInput: view.waitingInput, portCursor: view.ports[id]?.records.length ?? 0,
      ...(view.target.port ? {port: {input: view.target.port.input, output: view.target.port.output}} : {}),
      calls: view.calls.slice(-16).map(call => ({id: call.id, target: call.target})),
      ...(view.previousExecutionId ? {previousExecutionId: view.previousExecutionId} : {})}
  }
  async details(id: string) { const status = this.inspect(id).status; return {...await this.#control.details(id), status} }
  outcome(value: Parameters<Control['outcome']>[0]) { return this.#control.outcome(value) }
  value(ref: string): Promise<Json> { return this.#control.value(ref) }
  describeState(view: ExecutionView): Promise<Json> { return this.#control.describeState(view) }
  export(root?: string, allowance?: BundleLimits): Promise<Uint8Array> { return this.#control.export(root, allowance) }
  exportStream(root?: string, allowance?: BundleLimits): AsyncIterableIterator<Uint8Array> { return this.#control.exportStream(root, allowance) }
  get installations() { return this.#installations?.entries ?? noInstallations }
  readyPreparation(root: string, signal?: AbortSignal): Promise<void> {return this.#installed().ready(root, signal)}
  admit(bytes: Uint8Array): Promise<string> { return this.#control.admit(bytes) }
  retain(value: Json): Promise<string> {return this.#control.retain(value)}
  get selections() { return this.#installations?.selections ?? [] }
  get pendingInstallations() { return this.#installations?.pending ?? [] }
  selectInstallation(id: string, version: number, root: string | null, permissions?: readonly string[], connections?: InstallationConnections,
    admission?: Readonly<{conditions: readonly StateCondition[]; related: readonly StateWrite[]}>) {
    return this.#installed().select(id, version, root, admission?.conditions ?? [], permissions, connections, admission?.related ?? [])
  }
  prepareRequestedInstallations(): Promise<void> {return this.#installed().prepareRequested()}
  reviewInstallation(change: InstallationChange) { return this.#installed().reviewUpdate(change) }
  updateInstallation(change: InstallationChange, review: string) { return this.#installed().applyUpdate(change, review) }
  checkInstallation(id: string, version: number, root: string) { return this.#installed().check(id, version, root) }
  prepare(bytes: Uint8Array, permissions: readonly string[], connections?: InstallationConnections): Promise<string> { return this.#installed().prepare(bytes, permissions, connections) }
  inspectBundle(root: string, connections?: InstallationConnections) { return this.#installed().inspect(root, connections) }
  // within bounds what an agent started under another execution's authority
  // receives beyond its pinned permissions.
  async invoke(root: string, entry: string, input: Json | undefined, limits: Limits, requestId?: string, origin?: Json, signal?: AbortSignal,
    within?: readonly string[]): Promise<string> {
    await this.#installed().ready(root, signal)
    const accepted = this.#installed().entry(root, entry, within)
    return this.start(accepted.target, input, accepted.permissions, limits, requestId, origin, signal)
  }
  retainedConfiguration() {return this.#installations?.retainConfiguration() ?? Promise.resolve({entries: [], values: []})}
  close(finalize?: () => Promise<void>, release?: () => Promise<void>): Promise<void> {
    return this.#control.close(finalize, async () => {
      const stopped = await Promise.allSettled([Promise.resolve().then(() => this.#installations?.close()),
        Promise.resolve().then(() => release?.())])
      const failures = stopped.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
      if (failures.length === 1) throw failures[0]
      if (failures.length) throw new AggregateError(failures, 'Machine resources did not close')
    })
  }
  quiesce(generation: number, releasable?: () => boolean): Promise<boolean> {return this.#control.quiesce(generation, releasable)}
  // The work a live change must account for, read from the running machine
  // rather than an exported copy of History, which outgrows any fixed export
  // allowance: whether shutdown would find it idle, unfinished executions,
  // unresolved calls, and Usage receipts still awaiting their cost, each with
  // its original call when one is recorded.
  async work() {
    const revision = this.revision, idle = this.#control.idle
    const calls = new Map(this.executions.flatMap(execution => execution.calls.map(call => [address(call.id), {call, execution: execution.id}] as const)))
    const receipts = this.state ? await outstandingReceipts(this.state) : []
    return {revision, idle, unresolvedCalls: this.unresolvedCalls.length,
      executions: this.executions.filter(execution => !execution.outcome).map(execution => ({id: execution.id, status: executionStatus(execution),
        waitingInput: execution.waitingInput, unresolved: execution.calls.filter(call => !call.outcome).length})),
      outstandingUsageReceipts: receipts.map(receipt => {
        const original = calls.get(receipt.key)
        return {...receipt, call: original ? {id: original.call.id, execution: original.execution, name: original.call.target?.definition.name ?? null,
          dispatched: original.call.dispatched, outcome: original.call.outcome ?? null} : null}
      })}
  }
  // The identity of this machine's History through `revision`. A later reading
  // retains an earlier one exactly when it names the same identity.
  history(revision: number) {
    return {machineId: this.id, generation: this.generation, revision, head: this.#control.head(revision)}
  }
  #installed(): Installations {
    if (!this.available || !this.#installations) throw new Error('Machine installation is unavailable')
    return this.#installations
  }
}
