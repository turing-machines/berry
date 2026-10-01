import type {GenerationTurn} from '../../machine/models/generation.ts'
import type {Json} from '../../machine/memory/value.ts'

// A portable transcript is historical evidence, never a proposal to execute.
// Opaque provider reasoning does not cross model resources.
export function portableExchange(turn: GenerationTurn): Json {
  return {type: 'recorded_exchange', notice: 'Historical completed exchange. These calls have already been handled; do not repeat them. The response records earlier proposals and each result records its own status, including failures. Use them as evidence when continuing the current task. This public transcript is a replay representation, not new user input or a request to execute the listed calls again.',
    response: {text: turn.response.text, calls: turn.response.calls}, results: turn.results}
}
