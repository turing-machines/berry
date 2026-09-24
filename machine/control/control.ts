import { History } from '../history/history.ts'
import { address, immutable, type Json } from '../history/value.ts'
import type { Call, Outcome, Target } from './call.ts'
import type { Clock } from './clock.ts'
import { eventJson, readEvent, type Event } from './events.ts'
import { Execution, type ExecutionView } from './execution.ts'
import { validateLimits, type Limits } from './limits.ts'
import { targetOf, type Binding, type Step } from './step.ts'
import { validateDefinition, validateInput, validateOutput } from './tool-definition.ts'
import type { ToolResult } from './tool.ts'

const failure = (content: string): Outcome => ({ status: 'failed', content })

export class Control {
  readonly #history: History
  readonly #clock: Clock
  readonly #bindings = new Map<string, Readonly<{ target: Target; implementation: Binding }>>()
  readonly #executions = new Map<string, Execution>()
  readonly #active = new Set<string>()
  readonly #callOwners = new Map<string, string>()
  readonly #usage = new Map<string, { calls: number; steps: number }>()
  readonly #inFlight = new Map<string, AbortController>()
  readonly #unresolved = new Set<string>()
  readonly #capacity: number
  #closed = false
  #fault: unknown = null

  constructor(history: History, bindings: readonly Binding[], clock: Clock, capacity: number) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) throw new Error('Invalid machine concurrency')
    this.#history = history
    this.#clock = clock
    this.#capacity = capacity
    for (const binding of bindings) {
      if (!binding.id || !binding.version || this.#bindings.has(binding.id)) throw new Error('Invalid or duplicate binding')
      const target = immutable(targetOf(binding))
      validateDefinition(target.definition)
      this.#bindings.set(binding.id, { target, implementation: binding })
    }
    const available = new Set<string>()
    const read = (ref: string): Json => {
      if (!available.has(ref)) throw new Error('Event references a value not yet committed')
      return history.value(ref)
    }
    for (const commit of history.commits) {
      for (const ref of Object.keys(commit.values)) available.add(ref)
      this.#apply(commit.events.map(value => readEvent(value, read)), read)
    }
  }

  get machineId(): string { return this.#history.machineId }
  get revision(): number { return this.#history.revision }
  get executions(): readonly ExecutionView[] { return [...this.#executions.values()].map(execution => execution.view) }
  view(id: string, revision?: number): ExecutionView {
    if (revision === undefined) return this.#execution(id).view
    if (!Number.isSafeInteger(revision) || revision < 1 || revision > this.revision) throw new Error('Invalid history revision')
    let execution: Execution | undefined
    const available = new Set<string>()
    const read = (ref: string): Json => {
      if (!available.has(ref)) throw new Error('Historical event references a later value')
      return this.#history.value(ref)
    }
    for (const commit of this.#history.commits.slice(0, revision)) {
      for (const ref of Object.keys(commit.values)) available.add(ref)
      for (const value of commit.events) {
        const event = readEvent(value, read)
        if (event.executionId !== id) continue
        if (event.type === 'execution.started') execution = new Execution(event)
        else execution?.apply(event, read)
      }
    }
    if (!execution) throw new Error('Execution did not exist at this revision')
    return execution.view
  }
  value(ref: string): Json { return this.#history.value(ref) }

  start(targetId: string, input: Json | undefined, permissions: readonly string[], limits: Limits): string {
    this.#available()
    const target = this.#bindings.get(targetId)?.target
    if (!target || target.kind !== 'step') throw new Error('Startup requires a configured step binding')
    validateInput(target.definition, input)
    const now = this.#clock.now()
    validateLimits(limits, now)
    if (new Set(permissions).size !== permissions.length || permissions.some(id => !this.#bindings.has(id))) {
      throw new Error('Invalid execution permissions')
    }
    const id = `${this.machineId}/execution/${this.revision}`
    this.#commit([{ type: 'execution.started', executionId: id, at: now, target, input: input === undefined ? null : address(input),
      rootId: id, parentCallId: null, permissions, limits }], input === undefined ? [] : [input])
    return id
  }

  // One bounded reconciliation pass; accepted continuation lives in history.
  pump(): void {
    this.#available()
    for (const id of [...this.#active]) {
      let execution = this.#execution(id)
      if (execution.view.outcome) continue
      if (execution.view.limits.deadline <= this.#clock.now()) {
        this.#finishTree(id, { status: 'deadline', content: 'Execution deadline reached; external effects may remain unresolved' })
        continue
      }
      for (const call of execution.view.calls) {
        if (call.dispatched && !call.outcome && !this.#inFlight.has(call.id)) {
          this.#settle(call.id, { status: 'unknown', content: 'Dispatch was recorded but no result was committed' }, false)
        }
      }
      execution = this.#execution(id)
      if (execution.ready) this.#advance(execution.view)
    }
    for (const id of [...this.#active]) {
      const execution = this.#execution(id).view
      for (const call of execution.calls) {
        if (call.outcome || call.childId || call.dispatched) continue
        if (execution.limits.deadline <= this.#clock.now()) break
        if (this.#occupied() >= this.#capacity || this.#occupied(execution.rootId) >= execution.limits.concurrency) continue
        this.#dispatch(execution, call)
      }
    }
  }

  async run(id: string, signal?: AbortSignal): Promise<Outcome> {
    for (;;) {
      this.#available()
      const execution = this.view(id)
      if (execution.outcome) return execution.outcome
      if (signal?.aborted) this.cancel(id)
      this.pump()
      const outcome = this.view(id).outcome
      if (outcome) return outcome
      await this.#clock.wait(Math.max(1, Math.min(20, execution.limits.deadline - this.#clock.now())))
    }
  }

  cancel(id: string): void {
    this.#available()
    if (!this.view(id).outcome) this.#finishTree(id, { status: 'cancelled', content: 'Execution cancelled; external effects may remain unresolved' })
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    for (const controller of this.#inFlight.values()) controller.abort()
    this.#history.close()
  }

  #advance(execution: ExecutionView): void {
    const configured = this.#bindings.get(execution.target.id)
    if (!configured || address(configured.target) !== address(execution.target) || !('step' in configured.implementation)) {
      this.#finishTree(execution.id, failure('Recorded program binding is unavailable or changed'))
      return
    }
    const usage = this.#usage.get(execution.rootId)!
    if (usage.steps >= execution.limits.steps) {
      this.#finishTree(execution.id, failure('Shared step allowance exhausted'))
      return
    }
    const expected = this.revision
    let step: Step
    try {
      step = immutable(configured.implementation.step(Object.freeze({
        state: execution.state === null ? null : this.value(execution.state),
        input: execution.input === null ? undefined : this.value(execution.input),
        results: immutable(execution.inbox.map(id => ({ id, outcome: execution.calls.find(call => call.id === id)!.outcome! }))),
      })))
      if (!Array.isArray(step.calls) || !Array.isArray(step.consume)) throw new Error('Invalid step proposal')
      if (Object.keys(step).some(key => !['state', 'consume', 'calls', 'result'].includes(key))
        || new Set(step.consume).size !== step.consume.length || step.consume.some(id => !execution.inbox.includes(id))) {
        throw new Error('Invalid result consumption')
      }
      for (const request of step.calls) {
        if (!request || typeof request.target !== 'string'
          || Object.keys(request).some(key => !['target', 'args', 'permissions'].includes(key))
          || (request.permissions !== undefined && (!Array.isArray(request.permissions)
            || request.permissions.some((id: unknown) => typeof id !== 'string')))) throw new Error('Invalid call request')
      }
      if (usage.calls + step.calls.length > execution.limits.calls) throw new Error('Shared call allowance exhausted')
      if (step.result) {
        this.#validateOutcome(step.result)
        if (step.calls.length > 0 || execution.calls.some(call => !call.outcome)) throw new Error('Cannot return with open calls')
        if (step.result.status === 'completed') validateOutput(execution.target.definition, step.result.content)
      } else if (step.calls.length === 0 && execution.calls.every(call => call.outcome)) {
        throw new Error('Step has no continuation or pending call')
      }
    } catch {
      if (expected !== this.revision) throw new Error('Stale step proposal')
      this.#finishTree(execution.id, failure('Program proposed an invalid transition'))
      return
    }
    if (expected !== this.revision) throw new Error('Stale step proposal')
    if (execution.limits.deadline <= this.#clock.now()) {
      this.#finishTree(execution.id, { status: 'deadline', content: 'Deadline reached during step computation' })
      return
    }
    const at = this.#clock.now()
    const calls: Call[] = []
    const followups: Event[] = []
    const values: Json[] = [step.state]
    for (const [slot, request] of step.calls.entries()) {
      const id = `${this.machineId}/call/${expected}/${slot}`
      const target = this.#bindings.get(request.target)?.target ?? null
      let rejection: string | null = null
      const permissions: readonly string[] = request.permissions ?? execution.permissions
      try {
        if (!target || !execution.permissions.includes(request.target)) throw new Error('Target is unavailable or not granted')
        if (new Set(permissions).size !== permissions.length || permissions.some(id => !execution.permissions.includes(id))) {
          throw new Error('Child permissions exceed the caller')
        }
        validateInput(target.definition, request.args)
      } catch { rejection = 'Call was rejected before dispatch' }
      const childId = rejection === null && target?.kind === 'step' ? `${id}/execution` : null
      const call: Call = { id, target, args: request.args === undefined ? null : address(request.args), childId, dispatched: false, outcome: null }
      calls.push(call)
      if (request.args !== undefined) values.push(request.args)
      if (rejection) followups.push({ type: 'call.completed', executionId: execution.id, callId: id, at, outcome: failure(rejection), observed: false })
      if (childId && target) followups.push({ type: 'execution.started', executionId: childId, at, target,
        input: call.args, rootId: execution.rootId, parentCallId: id, permissions, limits: execution.limits })
    }
    const events: Event[] = [{ type: 'execution.stepped', executionId: execution.id, at, state: address(step.state), consume: step.consume, calls }, ...followups]
    if (step.result) this.#completionEvents(execution, step.result, events, at)
    this.#commit(events, values, expected)
  }

  #dispatch(execution: ExecutionView, call: Call): void {
    const binding = call.target ? this.#bindings.get(call.target.id) : undefined
    if (!binding || !call.target || address(binding.target) !== address(call.target)
      || !('tool' in binding.implementation) || !execution.permissions.includes(binding.target.id)) {
      this.#settle(call.id, failure('Recorded tool binding is unavailable or changed'), false)
      return
    }
    const controller = new AbortController()
    this.#commit([{ type: 'call.dispatched', executionId: execution.id, callId: call.id, at: this.#clock.now() }])
    // Durable IO can consume the remaining deadline before the actual send.
    if (execution.limits.deadline <= this.#clock.now()) {
      const outcome: Outcome = { status: 'deadline', content: 'Deadline elapsed before invoking the tool' }
      this.#finishTree(execution.id, outcome)
      this.#commit([{ type: 'call.observed', executionId: execution.id, callId: call.id, at: this.#clock.now(), outcome }])
      return
    }
    this.#inFlight.set(call.id, controller)
    let work: Promise<ToolResult>
    try {
      work = binding.implementation.tool.execute(call.args === null ? undefined : this.value(call.args), { id: call.id, signal: controller.signal })
    } catch { work = Promise.reject(new Error('Tool failed')) }
    void Promise.resolve(work).then(result => {
      const copy = immutable(result)
      if (typeof copy.isError !== 'boolean' || Object.keys(copy).sort().join() !== 'content,isError') throw new Error('Invalid tool result')
      if (!copy.isError) validateOutput(binding.target.definition, copy.content)
      return { status: copy.isError ? 'failed' as const : 'completed' as const, content: copy.content }
    }).catch((): Outcome => ({ status: 'unknown', content: 'Tool failed or returned an invalid result; external outcome is unknown' })).then(outcome => {
      if (!this.#closed && this.#fault === null) this.#settle(call.id, outcome, true)
    }).catch(error => { this.#fault = error }).finally(() => {
      this.#inFlight.delete(call.id)
    })
  }

  #settle(callId: string, outcome: Outcome, observed: boolean): void {
    const owner = this.#callOwners.get(callId)
    if (!owner) throw new Error('Unknown call')
    const call = this.view(owner).calls.find(item => item.id === callId)!
    const at = this.#clock.now()
    if (!call.outcome && observed && this.view(owner).limits.deadline <= at) {
      this.#finishTree(owner, { status: 'deadline', content: 'Execution deadline reached before result acceptance' })
      this.#commit([{ type: 'call.observed', executionId: owner, callId, outcome, at }])
      return
    }
    if (call.outcome) {
      if (observed) this.#commit([{ type: 'call.observed', executionId: owner, callId, outcome, at }])
      return
    }
    this.#commit([{ type: 'call.completed', executionId: owner, callId, outcome, at, observed }])
  }

  #finishTree(id: string, outcome: Outcome): void {
    const events: Event[] = []
    const at = this.#clock.now()
    const visit = (execution: ExecutionView): void => {
      for (const call of execution.calls) {
        if (call.outcome) continue
        if (call.childId) visit(this.view(call.childId))
        else events.push({ type: 'call.completed', executionId: execution.id, callId: call.id, at, outcome, observed: false })
      }
      this.#completionEvents(execution, outcome, events, at)
    }
    visit(this.view(id))
    this.#commit(events)
    for (const event of events) if (event.type === 'call.completed') this.#inFlight.get(event.callId)?.abort()
  }

  #completionEvents(execution: ExecutionView, outcome: Outcome, events: Event[], at: number): void {
    events.push({ type: 'execution.completed', executionId: execution.id, outcome, at })
    if (execution.parentCallId) {
      const owner = this.#callOwners.get(execution.parentCallId)!
      events.push({ type: 'call.completed', executionId: owner, callId: execution.parentCallId, outcome, at, observed: false })
    }
  }

  #commit(events: readonly Event[], values: readonly Json[] = [], expected = this.revision): void {
    this.#available()
    const frozen = immutable(events)
    const payloads: Json[] = [...values, ...frozen.flatMap(event => 'outcome' in event ? [event.outcome as Json] : [])]
    const added = new Map(payloads.map(value => [address(value), immutable(value)]))
    const read = (ref: string): Json => added.has(ref) ? added.get(ref)! : this.value(ref)
    const projections = this.#prepare(frozen, read)
    try { this.#history.commit(expected, frozen.map(eventJson), payloads) }
    catch (error) { this.#fault = error; throw error }
    this.#publish(frozen, projections)
  }

  #apply(events: readonly Event[], read: (ref: string) => Json): void {
    this.#publish(events, this.#prepare(events, read))
  }

  #prepare(events: readonly Event[], read: (ref: string) => Json): Map<string, Execution> {
    const changed = new Map<string, Execution>()
    for (const event of events) {
      readEvent(eventJson(event), read)
      if ('outcome' in event) this.#validateOutcome(event.outcome)
      if (event.type === 'execution.started') {
        if (this.#executions.has(event.executionId) || changed.has(event.executionId)) throw new Error('Duplicate execution')
        validateDefinition(event.target.definition)
        if (event.input !== null) read(event.input)
        changed.set(event.executionId, new Execution(event))
      } else {
        let execution = changed.get(event.executionId)
        if (!execution) {
          execution = new Execution(this.view(event.executionId))
          changed.set(event.executionId, execution)
        }
        execution.apply(event, read)
      }
    }
    return changed
  }

  #publish(events: readonly Event[], changed: ReadonlyMap<string, Execution>): void {
    for (const [id, execution] of changed) this.#executions.set(id, execution)
    for (const event of events) {
      if (event.type === 'execution.started') {
        this.#active.add(event.executionId)
        if (event.rootId === event.executionId) this.#usage.set(event.rootId, { calls: 0, steps: 0 })
      } else if (event.type === 'execution.stepped') {
        const usage = this.#usage.get(this.view(event.executionId).rootId)!
        usage.steps++
        usage.calls += event.calls.length
        for (const call of event.calls) this.#callOwners.set(call.id, event.executionId)
      } else if (event.type === 'execution.completed') this.#active.delete(event.executionId)
      else if (event.type === 'call.dispatched') this.#unresolved.add(event.callId)
      else if (event.type === 'call.observed' || (event.type === 'call.completed' && event.observed)) this.#unresolved.delete(event.callId)
    }
  }

  #occupied(rootId?: string): number {
    const ids = new Set([...this.#inFlight.keys(), ...this.#unresolved])
    return rootId === undefined ? ids.size : [...ids].filter(id => this.view(this.#callOwners.get(id)!).rootId === rootId).length
  }

  #execution(id: string): Execution {
    const execution = this.#executions.get(id)
    if (!execution) throw new Error(`Unknown execution: ${id}`)
    return execution
  }

  #validateOutcome(outcome: Outcome): void {
    immutable(outcome)
    if (!outcome || !['completed', 'failed', 'cancelled', 'deadline', 'unknown'].includes(outcome.status)
      || Object.keys(outcome).sort().join() !== 'content,status') throw new Error('Invalid outcome')
  }

  #available(): void {
    if (this.#closed) throw new Error('Control is closed')
    if (this.#fault !== null) throw new Error('Control stopped after a storage failure; reopen to reconcile', { cause: this.#fault })
  }
}
