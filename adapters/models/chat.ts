import type {GenerationInput, GenerationObservation, GenerationTurn} from '../../machine/models/generation.ts'
import {encode, type Json} from '../../machine/memory/value.ts'
import {isObject} from '../../utils/object.ts'
import {presentInput} from './input.ts'
import {portableExchange} from './replay.ts'
import {toolContent, budgetMessage, callNotification, portMessage} from './format.ts'

/** Shared Chat chronology; concrete profiles own content and continuation encoding. */
export function chatMessages(input: GenerationInput, instructions: string, content: (value: Json) => Json,
  continuation: (turn: GenerationTurn) => Json): Json[] {
  const messages: Json[] = [{role: 'system', content: instructions}]
  if (input.input !== undefined) messages.push({role: 'user', content: content(presentInput(input.input, input.inputSchema))})
  if (input.summary !== undefined) messages.push({role: 'user', content: `Context summary (derived from earlier completed exchanges):\n${input.summary}`})
  let previous: GenerationObservation | undefined, budgeted = false
  for (const turn of input.turns) {
    for (const notification of turn.notifications ?? []) messages.push({role: 'user', content: toolContent(callNotification(notification), content)})
    for (const message of turn.messages ?? []) messages.push({role: 'user', content: content(portMessage(message))})
    if (turn.budget) messages.push({role: 'user', content: budgetMessage(turn.budget, turn.observation, turn.callModes, previous, !budgeted)})
    budgeted ||= turn.budget !== undefined
    previous = turn.observation
    if (turn.replay === 'portable') {messages.push({role: 'user', content: toolContent(portableExchange(turn), content)}); continue}
    messages.push(continuation(turn))
    for (const result of turn.results) messages.push({role: 'tool', tool_call_id: result.id,
      content: result.outcome.status === 'completed' ? result.outcome.content === '' ? '' : toolContent(result.outcome.content, content) : encode(result.outcome)})
  }
  for (const notification of input.notifications ?? []) messages.push({role: 'user', content: toolContent(callNotification(notification), content)})
  for (const message of input.messages ?? []) messages.push({role: 'user', content: content(portMessage(message))})
  if (input.budget) messages.push({role: 'user', content: budgetMessage(input.budget, input.observation, input.callModes, previous, !budgeted)})
  return messages
}

// Providers require valid JSON even for past tool proposals that were rejected.
// Encode rejected source text as data on the next wire request. Original native
// continuation and the paired failure stay in History; this is never executable.
export function replayContinuation(turn: GenerationTurn): Json {
  const original = turn.response.continuation
  if (!isObject(original) || !Array.isArray(original.tool_calls)) return original
  let changed = false
  const calls = original.tool_calls.map(call => {
    if (!isObject(call) || !isObject(call.function) || typeof call.function.arguments !== 'string') return call
    try { JSON.parse(call.function.arguments); return call } catch { /* A rejected proposal needs a representable history entry. */ }
    if (!turn.response.calls.some(item => item.id === call.id && item.error)
      || !turn.results.some(item => item.id === call.id && item.outcome.status === 'failed')) {
      throw new Error('Malformed tool continuation requires its recorded rejection')
    }
    changed = true
    return {...call, function: {...call.function, arguments: encode({invalid_json_arguments: call.function.arguments})}}
  })
  return changed ? {...original, tool_calls: calls} : original
}
