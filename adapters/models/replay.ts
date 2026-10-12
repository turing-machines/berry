import type {GenerationTurn} from '../../machine/models/generation.ts'
import {encode, type Json} from '../../machine/memory/value.ts'
import {readContent} from '../../machine/ports/content.ts'

// A portable transcript is historical evidence, never a proposal to execute.
// Opaque provider reasoning does not cross model resources. Media inside a
// recorded result cannot stay nested in the transcript's JSON: the model
// content envelope carries media only at its top level, so the parts are
// lifted behind the exchange text in order, each result keeping a marker.
export function portableExchange(turn: GenerationTurn): Json {
  const media: Json[] = []
  const results = turn.results.map(result => {
    const content = readContent(result.outcome.content)
    const attached = content?.parts.filter(part => !('text' in part)) ?? []
    if (!content || !attached.length) return result
    media.push(...attached)
    return {...result, outcome: {...result.outcome, content: {text: content.parts.flatMap(part => 'text' in part ? [part.text] : []),
      attached_media: attached.length, notice: `${attached.length} media part(s) of this result follow the exchange, in recorded order`}}}
  })
  const exchange = {type: 'recorded_exchange', notice: 'Historical completed exchange. These calls have already been handled; do not repeat them. The response records earlier proposals and each result records its own status, including failures. Use them as evidence when continuing the current task. This public transcript is a replay representation, not new user input or a request to execute the listed calls again.',
    response: {text: turn.response.text, calls: turn.response.calls}, results}
  // Call arguments and nested descriptors are transcript data, never new attachments.
  return {parts: [{text: encode(exchange)}, ...media]}
}
