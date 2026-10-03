import type { ExecutionView } from '../machine/control/execution.ts'
import { immutable, type Json } from '../machine/memory/value.ts'
import { SingularPath } from '../utils/json-path.ts'

export type ExecutionDataAccess = Readonly<{
  atCall: (id: string) => Promise<ExecutionView>
  value: (address: string) => Promise<Json>
}>

export class ExecutionDataError extends Error {}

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
    for (const expression of expressions) {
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
        source = reference === null ? undefined : await this.#access.value(reference)
      } else {
        // Own reads see earlier calls, excluding this reader and later members
        // of its admission batch. Parent frames retain their exact child receipt.
        const boundary = depth === 0 ? owner.calls.findIndex(call => call.id === callId) : owner.calls.length
        if (boundary < 0) throw new Error('Execution data reader receipt is absent')
        const calls = owner.calls.slice(owner.position?.offset ?? 0, boundary)
        const index = keys[offset]
        if (typeof index !== 'number') throw new ExecutionDataError('Execution call selection requires an explicit array index, such as $.calls[0] or $.calls[-1] for one recorded call. Omit select to read the whole context, including the list of calls.')
        const call = calls[index < 0 ? calls.length + index : index]
        offset++
        if (call) {
          const field = keys[offset]
          if (field === 'input') {
            reference = call.args
            source = reference === null ? undefined : await this.#access.value(reference)
            offset++
          } else {
            source = {id: call.id, name: call.target?.definition.name ?? null,
              status: call.outcome?.status ?? (call.dispatched || call.childId ? 'running' : 'accepted'),
              ...(call.outcome ? {outcome: call.outcome} : {}),
              ...(call.outcome?.status === 'completed' ? {output: call.outcome.content} : {})}
          }
        }
      }
      const selected = path.select(source, offset)
      if (selected === undefined) throw new ExecutionDataError('Execution data is unavailable at ' + expression + '; select an existing input or recorded result. A pending call has no output.')
      values[expression] = selected as Json
      const target = owner.position?.target ?? owner.target
      sources[expression] = {executionId: owner.id, target: {id: target.id, version: target.version},
        atCall: depth ? (await frame(depth - 1)).parentCallId! : callId, ...(reference ? {value: reference} : {})}
    }
    return immutable({values, sources})
  }
}
