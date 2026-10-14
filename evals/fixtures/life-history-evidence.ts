import {isObject} from '../../utils/object.ts'

export type HistoryEvidenceCall = {name?: string | null; outcome?: {status: string; content: unknown}}
export function lifeHistoryEvidence(calls: readonly HistoryEvidenceCall[],
  original: (execution: string, position: number, text: string) => string | undefined) {
  const verified = new Set<string>(), retrieved = new Set<string>()
  for (const call of calls) {
    if (call.outcome?.status !== 'completed' || !call.name) continue
    const search = ['search_history', 'machine.history.search'].includes(call.name)
    if (!search && !['read_history', 'machine.execution.read'].includes(call.name)) continue
    const output = call.outcome.content
    // Control has already converted ToolResult into an Outcome. Both direct
    // capabilities and ordinary wrapper routines expose their original domain.
    if (!isObject(output) || output.isError === true) continue
    const spans = search ? output.hits : output.items
    if (!Array.isArray(spans)) continue
    for (const span of spans) {
      if (!isObject(span) || typeof span.text !== 'string') continue
      const source = search && isObject(span.metadata) ? span.metadata.source : span.source
      if (!isObject(source) || !isObject(source.history) || typeof source.history.execution !== 'string'
        || !Number.isSafeInteger(source.position) || Number(source.position) < 0) continue
      const id = original(source.history.execution, Number(source.position), span.text)
      if (id) {verified.add(id); if (search) retrieved.add(id)}
    }
  }
  return {verified: [...verified], retrieved: [...retrieved]}
}
