import type {GenerationTurn} from '../../machine/models/generation.ts'
import {encode, type Json} from '../../machine/memory/value.ts'
import {isObject} from '../../utils/object.ts'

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
