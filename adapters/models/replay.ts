import type {GenerationTurn} from '../../machine/models/generation.ts'
import {encode, type Json} from '../../machine/memory/value.ts'
import {isObject} from '../../utils/object.ts'

// A portable turn replays from its public parts: the visible text and the
// proposed calls, followed by their recorded results as ordinary tool results.
// Opaque provider reasoning never crosses a changed prefix or model. Wire
// arguments are objects; a non-object value travels in toolSchema's envelope.
const proposals = (turn: GenerationTurn) => turn.response.calls.map(call => ({id: call.id, name: call.name,
  args: call.args === undefined ? {} : isObject(call.args) ? call.args : {input: call.args}}))

export function chatPublicTurn(turn: GenerationTurn): Json {
  const calls = proposals(turn)
  return {role: 'assistant', content: turn.response.text,
    ...(calls.length ? {tool_calls: calls.map(call => ({id: call.id, type: 'function', function: {name: call.name, arguments: encode(call.args)}}))} : {})}
}

export function anthropicPublicTurn(turn: GenerationTurn): Json[] {
  return [...(turn.response.text ? [{type: 'text', text: turn.response.text}] : []),
    ...proposals(turn).map(call => ({type: 'tool_use', id: call.id, name: call.name, input: call.args}))]
}
