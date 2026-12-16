import type {EpochState} from '../models/epoch.ts'
import type {Value} from '../memory/value.ts'
import type {Outcome} from '../control/outcome.ts'
import {openTurn, completeTool, toolProgress, portableTurn, type Turn} from '../models/turn.ts'
import {describeReceipt, type ToolCall, type PendingTool, type ToolResult} from '../models/tool-result.ts'
import {projectResult} from './page.ts'
import type {TurnObservation} from '../models/turn-observation.ts'

// Invocation-local working projection reconstructed from an accepted continuation.
// Inputs are immutable captured Values; full history lives in the store.
export class Context {
  readonly turns: readonly Turn[]
  readonly outstanding: readonly PendingTool[]
  readonly epoch: EpochState | undefined
  readonly portable: number

  constructor(value: Value, epoch?: EpochState, portable = 0) {
    const turns = value as readonly Turn[]
    if (!Number.isSafeInteger(portable) || portable < 0 || portable > turns.length) {
      throw new Error('Portable turn prefix exceeds retained window')
    }
    this.epoch = epoch
    this.portable = portable
    this.outstanding = toolProgress(turns, [], epoch?.pending).pending
    this.turns = turns
    Object.freeze(this)
  }

  get pending(): ToolCall | undefined {
    const turn = this.turns.at(-1)
    return turn?.response.calls[turn.results.length]
  }

  // Strip provider-bound signed state when offered tools, model config, or
  // prior tool results change mid-epoch without inventing a synthetic summary.
  makePortable(source = this.turns): Context {
    if (source === this.turns && this.portable === source.length) return this
    const turns = Object.freeze(source.map(portableTurn))
    return new Context(turns, this.epoch, turns.length)
  }

  // The interrupted reply publishes bounded evidence. Original child
  // outcomes, including those completed during a wait, remain at their owner.
  interruption(outcome: (id: string) => Outcome | null, pending?: PendingTool): Value {
    const calls = [...this.epoch?.pending ?? [], ...this.turns.flatMap(turn =>
      turn.results.flatMap((result, i) => result.id === null ? [] : [{id: result.id, binding: turn.response.calls[i]!.binding}]))]
    if (pending) calls.push(pending)
    const results = calls.slice(-8).map(({id, binding}) => {
      const observed = outcome(id)
      return {call: id, binding, outcome: observed && projectResult(id, observed, 512, 'preview')}
    })
    const epoch = this.epoch
    return results.length || epoch ? {results, ...(epoch && {epoch: {
      epoch: epoch.epoch, source: epoch.source, goal: epoch.handoff.goal, next: epoch.handoff.next, open: epoch.handoff.open,
    }})} : null
  }

  accept(id: string, response: Value, observation: TurnObservation): Context {
    if (this.pending) throw new Error('Tool exchange is still pending')
    const turns = Object.freeze([...this.turns, openTurn(id, response, observation)])
    return new Context(turns, this.epoch, this.portable)
  }

  // Only a finished reply can retire its tool attachments. An intermediate
  // proposal may be collecting the other half of a comparison.
  releaseObservedFiles(): Context {
    let next: Turn[] | undefined
    let changed = false
    const detach = <R extends ToolResult>(result: R) => {
      const retained = describeReceipt(result, 'retained')
      if (retained !== result) changed = true
      return retained
    }
    for (const [i, turn] of this.turns.entries()) {
      changed = false
      const results = turn.results.length ? turn.results.map(detach) : turn.results
      const notifications = turn.notifications.length ? turn.notifications.map(detach) : turn.notifications
      if (changed) (next ??= [...this.turns])[i] = {...turn, results, notifications}
    }
    return next ? this.makePortable(next) : this
  }

  complete(result: ToolResult): Context {
    const turn = this.turns.at(-1)
    if (!turn) throw new Error('Generation Call is unavailable')
    return new Context(Object.freeze([...this.turns.slice(0, -1), completeTool(turn, result)]), this.epoch, this.portable)
  }
}
