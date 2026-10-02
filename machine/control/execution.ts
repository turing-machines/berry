import { immutable, type Json } from '../memory/value.ts'
import type { Call, Outcome, Target } from './call.ts'
import type { Event } from './events.ts'
import type { Limits } from './limits.ts'
import { appendMessage, consumeMessages, validatePort, type PortState } from '../ports/port.ts'
import {validateDefinition, validateInput, validateOutput} from './tool-definition.ts'

const emptyPort = (): PortState => ({ records: [], pending: [], bytes: 0 })

export type ExecutionView = Readonly<{
  id: string
  target: Target
  rootId: string
  parentCallId: string | null
  input: string | null
  state: string | null
  permissions: readonly string[]
  limits: Limits
  calls: readonly Call[]
  inbox: readonly string[]
  steps: number
  outcome: Outcome | null
  ports: Readonly<Record<string, PortState>>
  waitingInput: boolean
  again?: boolean
  requestId?: string
  previousExecutionId?: string
  position?: Readonly<{target: Target; input: string | null; permissions: readonly string[]; offset: number}>
}>

// Waiting is idle only after all accepted work and input have been consumed.
// The recorded wait flag can coexist with outgoing calls or queued messages.
export function executionStatus(view: ExecutionView) {
  return view.outcome?.status ?? (view.waitingInput && !view.again && !view.inbox.length
    && !view.calls.some(call => !call.outcome) && !(view.ports[view.id]?.pending.length)
    ? 'idle' as const : 'running' as const)
}

export class Execution {
  #view: ExecutionView
  #replay: Map<string, Set<string>> | undefined

  constructor(start: Extract<Event, { type: 'execution.started' }> | ExecutionView, replay = false) {
    if (replay) this.#replay = new Map()
    if (start.target.port) validatePort(start.target.port)
    this.#view = this.#snapshot('type' in start ? {
      id: start.executionId, target: start.target, rootId: start.rootId, parentCallId: start.parentCallId,
      input: start.input, state: null, permissions: start.permissions, limits: start.limits,
      calls: [], inbox: [], steps: 0, outcome: null,
      ports: start.target.port ? { [start.executionId]: emptyPort() } : {}, waitingInput: false,
      ...(start.requestId === undefined ? {} : { requestId: start.requestId }),
      ...(start.previousExecutionId === undefined ? {} : { previousExecutionId: start.previousExecutionId }),
    } : start)
  }

  // During open, this projection has no observers. Seal it before Control is
  // returned; ordinary admissions still prepare independent immutable views.
  seal(): void { this.#view = immutable(this.#view); this.#replay = undefined }
  #snapshot(view: ExecutionView): ExecutionView { return this.#replay ? view : immutable(view) }

  get view(): ExecutionView { return this.#view }
  get ready(): boolean { return this.#view.outcome === null
    && !this.#view.calls.slice(this.#view.position?.offset ?? 0).some(call => !call.async && !call.outcome)
    && (this.#view.steps === 0 || this.#view.again || this.#view.inbox.length > 0
    || this.#view.waitingInput && (this.#view.ports[this.#view.id]?.pending.length ?? 0) > 0) }

  async apply(event: Event, value: (ref: string) => Promise<Json>, exists: (ref: string) => void): Promise<void> {
    const current = this.#view
    if (event.executionId !== current.id) throw new Error('Wrong execution')
    if (event.type === 'execution.started') throw new Error('Execution already exists')
    if (event.type === 'execution.advanced') {
      const permissions = current.position?.permissions ?? current.permissions
      if (current.outcome || event.outcome.status !== 'completed' || event.target.kind !== 'step'
        || event.offset !== current.calls.length || current.calls.some(call => !call.outcome && !call.async)
        || !permissions.includes(event.target.id) || new Set(event.permissions).size !== event.permissions.length
        || event.permissions.some(id => !permissions.includes(id))) throw new Error('Invalid execution transfer')
      if (event.input !== null) exists(event.input)
      validateDefinition(event.target.definition)
      validateOutput((current.position?.target ?? current.target).definition,event.outcome.content)
      validateInput(event.target.definition,event.input === null ? undefined : await value(event.input))
      this.#view = this.#snapshot({...current, position: {target: event.target, input: event.input, permissions: event.permissions, offset: event.offset},
        state: null, again: true, waitingInput: false})
      return
    }
    if (event.type === 'call.reconciled') {
      const call = current.calls.find(call => call.id === event.callId)
      if (!call?.dispatched || !call.outcome || call.childId || call.reconciliation) throw new Error('Reconciliation requires an unreconciled terminal Tool call')
      this.#view = this.#snapshot({ ...current, calls: current.calls.map(item => item.id === call.id
        ? { ...item, reconciliation: { at: event.at, reason: event.reason } } : item) })
      return
    }
    if (event.type === 'call.observed') {
      if (!current.calls.some(call => call.id === event.callId && call.outcome)) throw new Error('Observation requires a terminal call')
      return
    }
    if (event.type === 'port.message' || event.type === 'port.consumed') {
      if (current.outcome) throw new Error('Execution is terminal')
      const call = event.portId === current.id ? undefined : current.calls.find(call => call.id === event.portId && !call.childId)
      const target = event.portId === current.id ? current.target : call?.target
      const port = Object.hasOwn(current.ports, event.portId) ? current.ports[event.portId] : undefined
      if (!target?.port || !port || call?.outcome || event.at >= current.limits.deadline) throw new Error('Port is not open')
      if (event.type === 'port.consumed' && (!call?.dispatched || !event.messages.length)
        || event.type === 'port.message' && call && event.message.direction === 'output' && !call.dispatched) {
        throw new Error('Tool port requires a dispatched call')
      }
      let replay = this.#replay?.get(event.portId)
      if (this.#replay && !replay) {
        replay = new Set(port.records.map(record => `${record.direction}/${record.id}`))
        this.#replay.set(event.portId, replay)
      }
      const next = event.type === 'port.message' ? appendMessage(port, target.port, event.message, await value(event.message.content), replay)
        : consumeMessages(port, event.messages, this.#replay !== undefined)
      this.#view = this.#snapshot({ ...current, ports: { ...current.ports, [event.portId]: next } })
      return
    }
    if (event.type === 'execution.stepped') {
      if (current.outcome) throw new Error('Execution is terminal')
      exists(event.state)
      if (new Set(event.consume).size !== event.consume.length || event.consume.some(id => !current.inbox.includes(id))) {
        throw new Error('Result was not available for consumption')
      }
      const ids = new Set(current.calls.map(call => call.id))
      const ports = { ...current.ports }
      if (event.wait !== undefined && typeof event.wait !== 'boolean') throw new Error('Invalid input wait')
      if (event.again !== undefined && typeof event.again !== 'boolean') throw new Error('Invalid step continuation')
      if (event.wait && !current.target.port?.input) throw new Error('Execution has no input port')
      if (event.consumeMessages !== undefined) {
        const port = ports[current.id]
        if (!port) throw new Error('Execution has no message port')
        ports[current.id] = consumeMessages(port, event.consumeMessages, this.#replay !== undefined)
      }
      for (const call of event.calls) {
        if (ids.has(call.id) || call.dispatched || call.outcome || call.reconciliation !== undefined || call.recoveries !== undefined) throw new Error('Invalid new call')
        if (call.rejected !== undefined && (call.rejected !== true || call.childId !== null || call.output)) throw new Error('Invalid rejected call')
        if (call.output !== undefined && (call.output !== true || !current.target.port?.output || !call.target?.port?.output)) {
          throw new Error('Invalid output forwarding')
        }
        if (call.async !== undefined && typeof call.async !== 'boolean') throw new Error('Invalid call mode')
        ids.add(call.id)
        if (call.args !== null) exists(call.args)
        if (call.target?.port && !call.childId) {
          validatePort(call.target.port)
          ports[call.id] = emptyPort()
        }
      }
      this.#view = this.#snapshot({ ...current, state: event.state, calls: [...current.calls, ...event.calls],
        inbox: current.inbox.filter(id => !event.consume.includes(id)), steps: current.steps + 1,
        ports, waitingInput: event.wait ?? false, ...(event.again || current.again ? {again: event.again ?? false} : {}) })
    } else if (event.type === 'execution.completed') {
      if (current.outcome || current.calls.some(call => !call.outcome)) throw new Error('Execution cannot complete with open calls')
      this.#view = this.#snapshot({ ...current, outcome: event.outcome, waitingInput: false })
    } else {
      const index = current.calls.findIndex(call => call.id === event.callId)
      const call = current.calls[index]
      if (!call || call.outcome) throw new Error('Call is not open')
      if (event.type === 'call.recovering') {
        if (current.outcome || !call.dispatched || call.childId || call.rejected || event.at >= current.limits.deadline) throw new Error('Call cannot be recovered')
        this.#view = this.#snapshot({...current, calls: current.calls.map(item => item.id === call.id
          ? {...item, recoveries: (item.recoveries ?? 0) + 1} : item)})
        return
      }
      if (event.type === 'call.dispatched' && (call.dispatched || call.childId || call.rejected)) throw new Error('Call cannot be dispatched')
      const calls = [...current.calls]
      calls[index] = event.type === 'call.dispatched' ? { ...call, dispatched: true } : { ...call, outcome: event.outcome }
      this.#view = this.#snapshot({ ...current, calls, inbox: event.type === 'call.completed' ? [...current.inbox, call.id] : current.inbox })
    }
  }
}
