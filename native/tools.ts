import {immutable} from '../machine/memory/value.ts'
import {targetOf, type Binding} from '../machine/control/step.ts'
import {validateDefinition} from '../machine/control/tool-definition.ts'
import type {Dependency} from './content.ts'

// Availability is derived from the installed suppliers and admitted authority.
// Each consumer records its selected contracts before execution; this view owns
// neither another registry nor an executable schema-loading capability.
// A vocabulary captured for a whole invocation joins its catalog suppliers. A
// per-request vocabulary offers what each supplier lists now: one slow catalog
// never delays the others, and the next request sees it once it is ready.
export function availableTools(bindings: readonly Binding[]) {
  return async (permissions: readonly string[], output = false, join = true): Promise<readonly Dependency[]> => (await Promise.all(bindings.map(async binding => {
    if (!permissions.includes(binding.id) || !('tool' in binding) || binding.tool.unavailable) return []
    const parent = targetOf(binding), catalog = binding.tool.catalog
    if (join) await catalog?.ready?.()
    const entries = catalog?.list()
    if (entries && (entries.length > 1024 || new Set(entries.map(entry => entry.name)).size !== entries.length))
      throw new Error('Invalid Tool catalog')
    const targets = entries ? entries.map(entry => ({target: {...parent, selection: entry.selection, definition: entry.definition}, operation: entry.name})) : [{target: parent}]
    return targets.map(({target, ...metadata}) => {
      validateDefinition(target.definition)
      return {target: immutable(target), ...metadata, permissions: [], ...(output && target.port?.output ? {output: true} : {})}
    })
  }))).flat()
}
