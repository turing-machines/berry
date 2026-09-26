import { readComposition } from './build.ts'
import { composeRoutines } from './compose.ts'
import type { ModelCatalog } from '../machine/models/catalog.ts'
import type { CompositionLoader } from '../machine/installations.ts'
import { targetOf } from '../machine/control/step.ts'

export function compositionLoader(catalog: ModelCatalog, ceiling: readonly string[]): CompositionLoader {
  const granted = Object.freeze([...ceiling])
  return (read, root, permissions, resources) => {
    if (new Set(permissions).size !== permissions.length || permissions.some(id => !granted.includes(id))) throw new Error('Installation permissions exceed the machine grant')
    const modelIds = new Set(catalog.bindings.map(binding => binding.id))
    const tools = resources.implementations.filter(binding => 'tool' in binding && !modelIds.has(binding.id) && granted.includes(binding.id))
    const source = readComposition(read, root)
    for (const id of source.definition.requirements) if (!permissions.includes(id)) throw new Error(`Composition requirement is not granted: ${id}`)
    const names = source.routines.map(routine => routine.definition.name)
    const routines = source.routines.length ? composeRoutines(source.routines, catalog, tools,
      [...permissions, ...names], new Map(), true) : []
    const used = new Set(routines.flatMap(routine => routine.permissions))
    const bindings = [...tools, ...catalog.bindings].filter(binding => used.has(binding.id))
    bindings.push(...routines.map(routine => routine.binding))
    const exposed = new Set([source.definition.entry, ...source.exports.map(definition => definition.definition.name)])
    return { bindings, exports: routines.filter(routine => exposed.has(targetOf(routine.binding).definition.name)).map(routine => ({
      name: targetOf(routine.binding).definition.name, target: routine.binding.id, permissions: routine.permissions,
      ...(source.routines.find(item => item.definition.name === targetOf(routine.binding).definition.name)?.conversation ? { conversation: true as const } : {}),
    })) }
  }
}
