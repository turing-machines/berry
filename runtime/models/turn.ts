import type {Value} from '../memory/value.ts'
import {Contract, type Schema} from '../linking/contract.ts'
import {generationResultSchema, readGenerationResult, type GenerationResult} from './generation-result.ts'
import {turnObservation, turnObservationProperties, type TurnObservation} from './turn-observation.ts'
import {toolResultSchema, type ToolResult, type PendingTool, type CompletedToolResult} from './tool-result.ts'

export type Turn = TurnObservation & Readonly<{id: string; response: GenerationResult;
  // Null records an admission receipt, not a completed effect. Later results
  // accompany the generation that actually observed them; old Turns stay exact.
  results: readonly ToolResult[]}>

// Public evidence can move to a new prefix. Signed provider state is meaningful
// only on its original wire prefix and never enters summaries or tool readers.
export function publicTurn(turn: Turn) {
  return {id: turn.id, content: turn.response.content, calls: turn.response.calls,
    results: turn.results, notifications: turn.notifications, ...(turn.userInput && {userInput: turn.userInput})}
}

export function portableTurn(turn: Turn): Turn {
  return turn.response.state === null ? turn : {...turn, response: {...turn.response, state: null}}
}

export const turnSchema: Schema = {
  type: 'object', additionalProperties: false, required: ['id', 'response', 'results', 'notifications'],
  properties: {id: {type: 'string', minLength: 1}, response: generationResultSchema,
    results: {type: 'array', items: toolResultSchema}, ...turnObservationProperties},
}

// This limit bounds the static schema itself. Invocation payload bounds remain
// at Call's capture/acceptance boundary, including every returned continuation.
const trajectory = new Contract({input: {type: 'array', items: turnSchema}}, 8192)

// Both context construction and provider projection consume this chronology.
// A completion can reference one earlier admission receipt exactly once.
export function toolProgress(turns: readonly Turn[], notifications: readonly CompletedToolResult[] = [], inherited: readonly PendingTool[] = [],
  completed?: (id: string, binding: string, outcome: CompletedToolResult['outcome'], input?: Value) => void) {
  trajectory.input(turns)
  const pending = new Map(inherited.map(call => [call.id, call.binding]))
  const identities = new Set(pending.keys())
  if (pending.size !== inherited.length) throw new Error('Duplicate inherited receipt')
  const observe = (results: readonly CompletedToolResult[]) => {
    for (const result of results) {
      const binding = pending.get(result.id)
      if (binding === undefined) throw new Error('Tool notification has no pending receipt')
      pending.delete(result.id)
      completed?.(result.id, binding, result.outcome)
    }
  }
  let settled = 0
  for (const [index, turn] of turns.entries()) {
    observe(turn.notifications)
    if (identities.has(turn.id)) throw new Error('Duplicate generation Call')
    identities.add(turn.id)
    const calls = turn.response.calls
    if (new Set(calls.map(call => call.id)).size !== calls.length || turn.results.length > calls.length
      || index < turns.length - 1 && turn.results.length !== calls.length) throw new Error('Incomplete tool exchange')
    for (const [index, result] of turn.results.entries()) {
      if (result.id === null) continue
      if (identities.has(result.id)) throw new Error('Duplicate tool Call')
      identities.add(result.id)
      const call = calls[index]!
      if (result.outcome === null) pending.set(result.id, call.binding)
      else completed?.(result.id, call.binding, result.outcome, 'input' in call ? call.input : undefined)
    }
    // A later notification can close a receipt whose original turn stays immutable.
    if (!pending.size && turn.results.length === calls.length) settled = index + 1
  }
  observe(notifications)
  return {settled, pending: Object.freeze([...pending].map(([id, binding]) => Object.freeze({id, binding})))}
}

export function openTurn(id: string, value: Value, observation: TurnObservation): Turn {
  const result = readGenerationResult(value)
  // The identity is the admitted generation Call, not a provider-generated ID.
  return Object.freeze({id, response: result, results: Object.freeze([]), ...turnObservation(observation)})
}

export function completeTool(turn: Turn, result: ToolResult): Turn {
  // Admissions reserve slots in proposal order. A completed synchronous
  // batch replaces each receipt in place before the next model request.
  if (result.id !== null && result.outcome !== null) {
    const slot = turn.results.findIndex(previous => previous.id === result.id && previous.outcome === null)
    if (slot >= 0) return Object.freeze({...turn, results: Object.freeze(turn.results.map(
      (previous, index) => index === slot ? Object.freeze(result) : previous))})
  }
  if (!turn.response.calls[turn.results.length]) throw new Error('No pending tool proposal')
  return Object.freeze({...turn, results: Object.freeze([...turn.results, Object.freeze(result)])})
}
