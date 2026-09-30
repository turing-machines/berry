import type { Machine } from '../machine/machine.ts'
import type { Binding } from '../machine/control/step.ts'
import { address, immutable } from '../machine/memory/value.ts'
import { validateInput } from '../machine/control/tool-definition.ts'
import { ModelRoutine } from '../native/model.ts'
import type {Tool} from '../machine/control/tool.ts'

type ContextAccess = Readonly<{
  atCall: Machine['queries']['atCall']
  value: Machine['value']
}>

// A granted child can read the native context that invoked it. The call receipt
// selects the owner and revision; no model-supplied ID can widen this scope.
export function contextTool(access: ContextAccess): Binding {
  const definition = immutable({ name: 'get_context',
    description: 'Read the native model context that invoked this routine, frozen at its call. Returns original input, messages, completed exchanges and the calling response. No arbitrary conversation or history lookup.',
    input: { type: 'object' as const, properties: {}, additionalProperties: false }, output: { type: 'object' as const } })
  const execute: Tool['execute'] = async (args, call) => {
    call.signal.throwIfAborted()
    validateInput(definition, args)
    const invocation = await access.atCall(call.id)
    if (!invocation.parentCallId) return { isError: true, content: 'Context requires a routine invoked by a native model caller' }
    const caller = await access.atCall(invocation.parentCallId)
    try {
      const context = ModelRoutine.context(caller.state === null ? null : await access.value(caller.state), (caller.position?.target ?? caller.target))
      const port = caller.ports[caller.id]
      const delivered = new Set(port?.records.filter(record => record.direction === 'input' && !port.pending.includes(record.id)).map(record => record.id))
      const turn = [context.pending, ...context.turns.toReversed()]
        .find(turn => turn.messages?.some(message => delivered.has(message.id)))
      const messages = (turn?.messages ?? []).filter(message => delivered.has(message.id))
      const inputRef = caller.position ? caller.position.input : caller.input
      const input = inputRef === null ? {} : { input: await access.value(inputRef) }
      call.signal.throwIfAborted()
      return { isError: false, content: { ...context, ...input, messages, callId: invocation.parentCallId,
        calls: caller.calls.slice(caller.position?.offset ?? 0).map(({id, target, childId}) => ({id, target, childId})) } }
    } catch {
      call.signal.throwIfAborted()
      return { isError: true, content: 'Caller has no readable native model context' }
    }
  }
  return {id: definition.name, version: address({implementation: 'context-v1', definition}), tool: {definition, execute, recover: execute}}
}
