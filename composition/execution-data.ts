import {readOutcome} from '../machine/control/call.ts'
import type { ExecutionView } from '../machine/control/execution.ts'
import { immutable, type Json } from '../machine/memory/value.ts'
import { SingularPath } from '../utils/json-path.ts'

export type ExecutionDataAccess = Readonly<{
  atCall: (id: string) => Promise<ExecutionView>
  value: (address: string) => Promise<Json>
}>

export class ExecutionDataError extends Error {}
// The request was valid and the data is not there: one such selection among
// several is reported beside the others instead of refusing all of them.
class Unavailable extends ExecutionDataError {}

// A recorded call selects every owner. Traversal never accepts an execution ID,
// reads private Step state, or follows siblings into their local conversations.
export class ExecutionData {
  readonly #access: ExecutionDataAccess

  constructor(access: ExecutionDataAccess) { this.#access = access }

  async select(callId: string, expressions: readonly string[]): Promise<Json> {
    if (!expressions.length || expressions.length > 128 || new Set(expressions).size !== expressions.length)
      throw new ExecutionDataError('Execution data requires 1-128 distinct singular JSONPath selections')
    const frames = new Map<number, Promise<ExecutionView>>()
    const frame = (depth: number): Promise<ExecutionView> => {
      if (!frames.has(depth)) frames.set(depth, depth === 0 ? this.#access.atCall(callId) : frame(depth - 1).then(parent => {
        if (!parent.parentCallId) throw new ExecutionDataError('The requested caller depth is unavailable')
        return this.#access.atCall(parent.parentCallId)
      }))
      return frames.get(depth)!
    }
    const values: Record<string, Json> = Object.create(null)
    const sources: Record<string, Json> = Object.create(null)
    const unavailable: Record<string, string> = Object.create(null)
    for (const expression of expressions) try {
      let path: SingularPath
      try { path = new SingularPath(expression) }
      catch { throw new ExecutionDataError('Execution data requires a supported singular JSONPath: ' + expression) }
      const keys = path.keys
      let depth = 0
      while (keys[depth] === 'parent') depth++
      if (depth > 128 || !['input', 'calls'].includes(String(keys[depth])))
        throw new ExecutionDataError('Execution data selects $.input or $.calls[index], optionally through $.parent; the root $ alone, private state and arbitrary history are unavailable. Omit select to read the whole context')
      const owner = await frame(depth)
      let source: Json | undefined, offset = depth + 1, reference: string | null = null
      if (keys[depth] === 'input') {
        reference = owner.position ? owner.position.input : owner.input
        // A conversation is started without an invocation value and reads its
        // port; its context is the whole read, not a selectable input.
        if (reference === null) throw new Unavailable('Execution data is unavailable at ' + expression
          + ': that execution was started without an invocation input, as a conversation is. Omit select to read its complete context, or select $.calls[index] for one recorded call.')
        source = await this.#access.value(reference)
      } else {
        // Own reads see earlier calls, excluding this reader and later members
        // of its admission batch. Parent frames retain their exact child receipt.
        const boundary = depth === 0 ? owner.calls.findIndex(call => call.id === callId) : owner.calls.length
        if (boundary < 0) throw new Error('Execution data reader receipt is absent')
        const calls = owner.calls.slice(owner.position?.offset ?? 0, boundary)
        const index = keys[offset]
        const identity = (call: typeof calls[number]) => ({id: call.id, name: call.target?.definition.name ?? null,
          status: call.outcome?.status ?? (call.dispatched || call.childId ? 'running' : 'accepted')})
        // The bare list carries identities only: code finds the index of an
        // exact call ID here, then selects that call's recorded result.
        if (index === undefined) source = calls.map(identity)
        else if (typeof index !== 'number') throw new ExecutionDataError('Execution call selection requires an explicit array index, such as $.calls[0] or $.calls[-1] for one recorded call, or the bare $.calls for the identities of every recorded call. Omit select to read the whole context.')
        const call = typeof index === 'number' ? calls[index < 0 ? calls.length + index : index] : undefined
        if (typeof index === 'number') offset++
        if (call) {
          const field = keys[offset]
          if (field === 'input') {
            reference = call.args
            source = reference === null ? undefined : await this.#access.value(reference)
            offset++
          } else {
            const outcome = call.outcome ? await readOutcome(call.outcome, ref => this.#access.value(ref)) : null
            source = {...identity(call), ...(outcome ? {outcome} : {}),
              ...(outcome?.status === 'completed' ? {output: outcome.content} : {})}
          }
        }
      }
      const selected = path.select(source, offset)
      if (selected === undefined) throw new Unavailable('Execution data is unavailable at ' + expression + '; select an existing input or recorded result. A pending call has no output.')
      values[expression] = selected as Json
      const target = owner.position?.target ?? owner.target
      sources[expression] = {executionId: owner.id, target: {id: target.id, version: target.version},
        atCall: depth ? (await frame(depth - 1)).parentCallId! : callId, ...(reference ? {value: reference} : {})}
    } catch (error) {
      if (!(error instanceof Unavailable)) throw error
      unavailable[expression] = error.message
    }
    // A reader that asked for its own input and its caller's lost both when
    // the caller was a conversation. What exists is returned; what does not is
    // named with its reason. Nothing resolved is still a refusal.
    const missing = Object.keys(unavailable)
    if (missing.length === expressions.length) throw new ExecutionDataError(missing.map(expression => unavailable[expression]).join(' '))
    return immutable({values, sources, ...(missing.length ? {unavailable} : {})})
  }
}
