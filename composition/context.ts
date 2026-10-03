import type { Machine } from '../machine/machine.ts'
import type { Binding } from '../machine/control/step.ts'
import type { ExecutionView } from '../machine/control/execution.ts'
import { address, immutable } from '../machine/memory/value.ts'
import { validateInput } from '../machine/control/tool-definition.ts'
import {readModelContext} from '../machine/models/state.ts'
import type {Tool} from '../machine/control/tool.ts'
import {contextPage} from '../machine/context/projection.ts'
import {ExecutionData, ExecutionDataError} from './execution-data.ts'

type ContextAccess = Readonly<{
  atCall: Machine['queries']['atCall']
  value: Machine['value']
  describeState: Machine['describeState']
}>

// A granted child can read the public model context that invoked it. The call receipt
// selects the owner and revision; no model-supplied ID can widen this scope.
export function contextTool(access: ContextAccess): Binding {
  const data = new ExecutionData(access)
  const definition = immutable({ name: 'get_context',
    description: 'Read recorded execution data under this call. With select, resolve 1-128 distinct singular JSONPath expressions over this execution input/calls or parent.input/calls, recursively. Each parent is frozen at its child admission; calls require an exact array index and expose id/name/status/input/outcome and output only on success. Returns selected values and source identities, not private Step state or arbitrary histories. A selection whose data does not exist, such as parent.input of a caller that is a conversation, is named under unavailable with its reason while the others resolve; the call fails only when none resolves. Without select, read the public model context that invoked this routine; with result, page an exact retained Tool result from that frozen context. select and result are mutually exclusive.',
    input: { type: 'object' as const, properties: {select: {type: 'array' as const, items: {type: 'string' as const}, description: 'Exact singular JSONPath selections over values that exist, for example $.input or $.calls[0].output; $.parent.input reads the calling routine only when that caller was itself invoked with an input, and the bare $.parent.calls lists that caller\'s recorded calls as {id, name, status} so that an exact call ID can be found and its index read. This is a recorded read, not an instruction to invoke work. A missing value or pending output fails explicitly.'}, result: {type: 'object' as const, properties: {
      turn: {type: 'string' as const, description: 'Exact retained turn ID from this caller context; not a new execution or another conversation.'}, call: {type: 'string' as const, description: 'Exact terminal Tool result ID within that turn. Copy the pair together from the context or derived observation metadata.'},
      offset: {type: 'integer' as const, minimum: 0, description: 'UTF-8 byte offset, default 0. Continue with the returned next offset; this is not a line number or an instruction to rerun the Tool.'}, limit: {type: 'integer' as const, minimum: 4, maximum: 4096, description: 'Maximum UTF-8 bytes for this page, default 2048. Inspect completeness and continue paging before claiming facts about omitted content.'},
    }, required: ['turn', 'call'], additionalProperties: false}}, additionalProperties: false }, output: { type: 'object' as const } })
  const execute: Tool['execute'] = async (args, call) => {
    call.signal.throwIfAborted()
    validateInput(definition, args)
    const selection = (args as {select?: string[]; result?: unknown}).select
    if (selection) {
      if (Object.hasOwn(args!, 'result')) return {isError: true, content: 'Context select and result are mutually exclusive'}
      try {
        const content = await data.select(call.id, selection)
        call.signal.throwIfAborted()
        return {isError: false, content}
      } catch (error) {
        call.signal.throwIfAborted()
        if (error instanceof ExecutionDataError) return {isError: true, content: error.message}
        throw error
      }
    }
    const invocation = await access.atCall(call.id)
    if (!invocation.parentCallId) return { isError: true, content: 'Context requires a routine invoked by a model caller. This invocation has no such parent context. Use the explicit routine input and granted readers; do not invent user intent.' }
    // Code between a model caller and this routine is plumbing, such as a
    // continuation that re-invokes a position: the nearest ancestor with a
    // public model context is the caller whose conversation is read. The read
    // still follows the call receipt chain; no argument selects a frame.
    let callId: string | null = invocation.parentCallId, caller: ExecutionView | undefined, context: ReturnType<typeof readModelContext> | undefined
    try {
      while (callId) {
        const candidate: ExecutionView = await access.atCall(callId)
        try { context = readModelContext(await access.describeState(candidate)); caller = candidate; break }
        catch { callId = candidate.parentCallId }
      }
    } catch {
      call.signal.throwIfAborted()
      return { isError: true, content: 'Caller frames could not be read at this invocation.' }
    }
    if (!caller || !context) {
      call.signal.throwIfAborted()
      return { isError: true, content: 'Caller has no readable public model context at this invocation. This is an access or context-availability failure, not an empty user request. Continue from explicit input or report which requirement cannot be read.' }
    }
    try {
      const selection = (args as {result?: {turn: string; call: string; offset?: number; limit?: number}}).result
      if (selection) {
        const result = context.turns.find(turn => turn.id === selection.turn)?.results.find(result => result.id === selection.call)
        if (!result || result.outcome.status === 'accepted') return {isError: true, content: `No retained terminal result at turn=${selection.turn}, call=${selection.call}. Select an exact completed result from this frozen caller context; this reader does not rerun Tools.`}
        const page = contextPage(result.outcome.content, selection.offset ?? 0, selection.limit ?? 2048)
        call.signal.throwIfAborted()
        return {isError: false, content: {turn: selection.turn, call: selection.call, status: result.outcome.status, ...page}}
      }
      const port = caller.ports[caller.id]
      const delivered = new Set(port?.records.filter(record => record.direction === 'input' && !port.pending.includes(record.id)).map(record => record.id))
      const turn = [context.pending, ...context.turns.toReversed()]
        .find(turn => turn.messages?.some(message => delivered.has(message.id)))
      const messages = (turn?.messages ?? []).filter(message => delivered.has(message.id))
      const inputRef = caller.position ? caller.position.input : caller.input
      const input = inputRef === null ? {} : { input: await access.value(inputRef) }
      call.signal.throwIfAborted()
      return { isError: false, content: { ...context, ...input, messages, callId,
        // Identify each admitted call; complete Tool definitions belong to the caller's request, not to every reader.
        calls: caller.calls.slice(caller.position?.offset ?? 0).map(({id, target, childId}) =>
          ({id, target: target && {id: target.id, name: target.definition.name}, childId})) } }
    } catch {
      call.signal.throwIfAborted()
      return { isError: true, content: 'Caller has no readable public model context at this invocation. This is an access or context-availability failure, not an empty user request. Continue from explicit input or report which required caller evidence is unavailable.' }
    }
  }
  return {id: definition.name, version: address({implementation: 'context-v1', definition}), tool: {definition, execute, recover: execute}}
}
