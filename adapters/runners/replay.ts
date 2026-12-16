import type {InvocationContext} from '../../runtime/control/executor.ts'
import type {Continuation, Resumption, Suspension} from '../../runtime/control/call/suspension.ts'
import type {Value} from '../../runtime/memory/value.ts'

export const replayPosition = '__replay__'
type Budget = Readonly<{remainingCalls: number; remainingTimeMs: number}>
type Entry = Readonly<{id: number; value: Value} | {id: number; call: string} | {id: number; read: number}>
type Pending = Readonly<{consuming: number} | {readyIds: readonly number[]}>
type State = Pending & Readonly<{budget: Budget; done: readonly Entry[]}>

const operationId = (id: unknown): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id >= 0

// A resumed JS or Python process replays resolutions in acceptance order.
// Only Control supplies their values. The process proposes the next operation.
export class RunnerReplay {
  readonly #ctx: InvocationContext
  readonly #done: readonly Entry[]
  readonly #selected?: number
  readonly #budget: Budget

  constructor(ctx: InvocationContext, budget: Budget) {
    this.#ctx = ctx
    const state = ctx.continuation?.state as State | undefined
    this.#budget = state?.budget ?? budget
    if (!state) {this.#done = []; return}
    const step = ctx.resumption
    if (!step) throw new Error('Missing runner resumption')
    if (step.operation === 'ready') {
      const selected = 'readyIds' in state && state.readyIds[step.selected]
      if (!operationId(selected)) throw new Error('Unknown ready operation')
      this.#selected = selected
      this.#done = state.done
    } else {
      if (!('consuming' in state)) throw new Error('Missing runner operation')
      this.#done = [...state.done, this.#record(state.consuming, step)]
    }
  }

  #record(id: number, step: Resumption): Entry {
    switch (step.operation) {
      case 'call.start': return {id, value: {id: step.id}}
      case 'call.wait': return {id, call: step.id}
      case 'call.read':
      case 'io.read': {
        if (step.message.done) return {id, value: step.message}
        const reads = this.#ctx.io.previous
        if (!reads?.length) throw new Error('Missing consumed message receipt')
        return {id, read: reads.length - 1}
      }
      case 'timer.delay':
      case 'io.write': return {id, value: null}
      default: throw new Error(`Unexpected replay operation: ${step.operation}`)
    }
  }

  input() {
    return {budget: this.#budget, resumption: null, continuation: {position: replayPosition,
      state: {done: this.#done, selectedReadyOpId: this.#selected}}}
  }

  async read(index: number) {
    const entry = this.#done[index]
    if (!operationId(index) || !entry || 'value' in entry) throw new Error('Unknown recorded result')
    if ('read' in entry) {
      if (!this.#ctx.io.previous) throw new Error('Missing consumed message receipt')
      return {done: false, value: await this.#ctx.io.previous.read(entry.read)}
    }
    const outcome = this.#ctx.completed(entry.call, 'settled')
    if (!outcome) throw new Error(`Recorded child result is unavailable: ${entry.call}`)
    return outcome
  }

  suspend(state: Value, wait: Suspension['wait']): Continuation {
    if (!state || typeof state !== 'object') throw new Error('Missing replay position')
    let pending: Pending
    if (wait.operation === 'ready') {
      if (!('readyIds' in state) || !Array.isArray(state.readyIds) || state.readyIds.length !== wait.choices.length
        || !state.readyIds.every(operationId)) throw new Error('Invalid ready operations')
      pending = {readyIds: state.readyIds}
    } else {
      if (!('consuming' in state) || !operationId(state.consuming)) throw new Error('Invalid replay operation')
      pending = {consuming: state.consuming}
    }
    return {position: replayPosition, state: {budget: this.#budget, done: this.#done, ...pending}}
  }
}
