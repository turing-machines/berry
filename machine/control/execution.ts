import { immutable, type Json } from '../history/value.ts'
import type { Call, Outcome, Target } from './call.ts'
import type { Event } from './events.ts'
import type { Limits } from './limits.ts'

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
}>

export class Execution {
  #view: ExecutionView

  constructor(start: Extract<Event, { type: 'execution.started' }> | ExecutionView) {
    this.#view = immutable('type' in start ? {
      id: start.executionId, target: start.target, rootId: start.rootId, parentCallId: start.parentCallId,
      input: start.input, state: null, permissions: start.permissions, limits: start.limits,
      calls: [], inbox: [], steps: 0, outcome: null,
    } : start)
  }

  get view(): ExecutionView { return this.#view }
  get ready(): boolean { return this.#view.outcome === null && (this.#view.steps === 0 || this.#view.inbox.length > 0) }

  apply(event: Event, value: (ref: string) => Json): void {
    const current = this.#view
    if (event.executionId !== current.id) throw new Error('Wrong execution')
    if (event.type === 'execution.started') throw new Error('Execution already exists')
    if (event.type === 'call.observed') {
      if (!current.calls.some(call => call.id === event.callId && call.outcome)) throw new Error('Observation requires a terminal call')
      return
    }
    if (event.type === 'execution.stepped') {
      if (current.outcome) throw new Error('Execution is terminal')
      value(event.state)
      if (new Set(event.consume).size !== event.consume.length || event.consume.some(id => !current.inbox.includes(id))) {
        throw new Error('Result was not available for consumption')
      }
      const ids = new Set(current.calls.map(call => call.id))
      for (const call of event.calls) {
        if (ids.has(call.id) || call.dispatched || call.outcome) throw new Error('Invalid new call')
        ids.add(call.id)
        if (call.args !== null) value(call.args)
      }
      this.#view = immutable({ ...current, state: event.state, calls: [...current.calls, ...event.calls],
        inbox: current.inbox.filter(id => !event.consume.includes(id)), steps: current.steps + 1 })
    } else if (event.type === 'execution.completed') {
      if (current.outcome || current.calls.some(call => !call.outcome)) throw new Error('Execution cannot complete with open calls')
      this.#view = immutable({ ...current, outcome: event.outcome })
    } else {
      const index = current.calls.findIndex(call => call.id === event.callId)
      const call = current.calls[index]
      if (!call || call.outcome) throw new Error('Call is not open')
      if (event.type === 'call.dispatched' && (call.dispatched || call.childId)) throw new Error('Call cannot be dispatched')
      const calls = [...current.calls]
      calls[index] = event.type === 'call.dispatched' ? { ...call, dispatched: true } : { ...call, outcome: event.outcome }
      this.#view = immutable({ ...current, calls, inbox: event.type === 'call.completed' ? [...current.inbox, call.id] : current.inbox })
    }
  }
}
