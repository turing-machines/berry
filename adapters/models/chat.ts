import type {GenerationInput, GenerationTurn} from '../../machine/models/generation.ts'
import {encode, type Json} from '../../machine/memory/value.ts'
import {isObject} from '../../utils/object.ts'
import {presentInput} from './input.ts'
import {chatPublicTurn} from './replay.ts'
import {toolContent, budgetMessage, callNotification, portMessage} from './format.ts'

/** The one order a model hears its context in: invocation input, the summary
 * of earlier exchanges, then per turn the call notifications, port messages and
 * allowance notice that preceded it, and the turn itself; then what arrived
 * since. A profile spells a turn: the model's response and its tool results. */
export function chronology(input: GenerationInput, content: (value: Json) => Json, spell: (turn: GenerationTurn) => readonly Json[]): Json[] {
  const messages: Json[] = []
  const arrived = (notifications: GenerationInput['notifications'], sent: GenerationInput['messages'], budget: GenerationInput['budget']) => {
    for (const notification of notifications ?? []) messages.push({role: 'user', content: toolContent(callNotification(notification), content)})
    for (const message of sent ?? []) messages.push({role: 'user', content: content(portMessage(message))})
    const text = budget && budgetMessage(budget)
    if (text) messages.push({role: 'user', content: text})
  }
  if (input.input !== undefined) messages.push({role: 'user', content: content(presentInput(input.input, input.inputSchema))})
  if (input.summary !== undefined) messages.push({role: 'user', content: `Context summary (derived from earlier completed exchanges):\n${input.summary}`})
  for (const turn of input.turns) {
    arrived(turn.notifications, turn.messages, turn.budget)
    messages.push(...spell(turn))
  }
  arrived(input.notifications, input.messages, input.budget)
  return messages
}

/** Chat Completions: instructions as the system message, a turn as its
 * continuation followed by one tool message per result. */
export function chatMessages(input: GenerationInput, instructions: string, content: (value: Json) => Json,
  continuation: (turn: GenerationTurn) => Json): Json[] {
  return [{role: 'system', content: instructions}, ...chronology(input, content, turn => [
    turn.replay === 'portable' ? chatPublicTurn(turn) : continuation(turn),
    ...turn.results.map(result => ({role: 'tool', tool_call_id: result.id,
      content: result.outcome.status === 'completed' ? result.outcome.content === '' ? '' : toolContent(result.outcome.content, content) : encode(result.outcome)}))])]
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
