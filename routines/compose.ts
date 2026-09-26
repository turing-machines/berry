import { address, immutable } from '../machine/memory/value.ts'
import { targetOf, type Binding } from '../machine/control/step.ts'
import type { Target } from '../machine/control/call.ts'
import { ModelCatalog } from '../machine/models/catalog.ts'
import type { RoutineDefinition } from './parse.ts'
import { Routine, type ContextPolicy } from './routine.ts'

export function composeRoutines(definitions: readonly RoutineDefinition[], catalog: ModelCatalog,
  bindings: readonly Binding[], permissions: readonly string[], context: ReadonlyMap<string, ContextPolicy> = new Map(), scoped = false): readonly Routine[] {
  if (!definitions.length) throw new Error('Composition requires at least one routine')
  if (bindings.some(binding => !('tool' in binding))) throw new Error('Native composition accepts external Tools; code steps require explicit composition')
  const external = [...catalog.bindings, ...bindings]
  const targets = new Map(external.map(binding => [binding.id, immutable(targetOf(binding))]))
  if (targets.size !== external.length) throw new Error('Duplicate external binding ID')
  const sources = [...definitions].map(immutable).sort((a, b) => a.definition.name < b.definition.name ? -1 : a.definition.name > b.definition.name ? 1 : 0)
  const names = new Set(sources.map(source => source.definition.name))
  if (names.size !== sources.length || [...names].some(name => targets.has(name))) throw new Error('Duplicate routine or external binding ID')
  const policies = new Map(context)
  const dependencies = (source: RoutineDefinition) => source.context?.summary
    ? [...source.tools, source.context.summary] : source.tools
  for (const [name, policy] of policies) {
    if (!names.has(name) || typeof policy.version !== 'string' || !policy.version.trim() || typeof policy.select !== 'function') {
      throw new Error('Invalid routine context policy')
    }
  }
  const grants = new Set(permissions)
  if (grants.size !== permissions.length || permissions.some(id => !targets.has(id) && !names.has(id))) throw new Error('Invalid composition permissions')
  const nodes = sources.map(source => {
    if (source.questions !== undefined && policies.has(source.definition.name)) throw new Error('Generation context policy cannot be used for classification')
    if (source.context && policies.has(source.definition.name)) throw new Error('A routine has one context policy')
    if (source.context?.summary) {
      const summary = sources.find(candidate => candidate.definition.name === source.context!.summary)
      if (!summary || summary.questions || summary.tools.length || summary.context || summary.port || summary.definition.input || summary.definition.output
        || policies.has(summary.definition.name)) throw new Error('Summary must name a plain text generation routine without tools or context policy')
    }
    for (const id of source.tools) if (!names.has(id) && !targets.has(id)) throw new Error(`Routine tool is unavailable: ${id}`)
    const model = source.questions === undefined
      ? catalog.resolve(source.model, { operation: 'generation', tools: source.tools.length > 0, structured_output: source.definition.output !== undefined })
      : catalog.resolve(source.model, { operation: 'classification' })
    return { source, model }
  })
  const byName = new Map(nodes.map(node => [node.source.definition.name, node]))
  const required = new Map<string, readonly string[]>()
  for (const node of nodes) {
    const needed = new Set<string>()
    const visited = new Set<string>()
    const pending = [node.source.definition.name]
    while (pending.length) {
      const name = pending.pop()!
      if (visited.has(name)) continue
      visited.add(name)
      const current = byName.get(name)!
      needed.add(current.model.descriptor.connection)
      for (const id of dependencies(current.source)) {
        needed.add(id)
        if (byName.has(id)) pending.push(id)
      }
    }
    for (const id of needed) if (!grants.has(id)) throw new Error(`Routine dependency is not granted: ${id}`)
    required.set(node.source.definition.name, Object.freeze([...needed].sort()))
  }
  const referenced = new Set(nodes.flatMap(node => [node.model.descriptor.connection, ...dependencies(node.source)]))
  const composition = immutable({ implementation: 'routine-v1',
    routines: nodes.map(({ source, model }) => ({ source, model: model.descriptor, settings: model.settings,
      permissions: required.get(source.definition.name)!,
      ...(policies.has(source.definition.name) ? { context: { version: policies.get(source.definition.name)!.version } } : {}) })),
    tools: [...targets.values()].filter(target => referenced.has(target.id)).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  })
  const version = address(composition)
  const identity = (name: string): string => scoped && names.has(name) ? `${version}/${name}` : name
  const granted = (name: string): readonly string[] => (required.get(name) ?? []).map(identity)
  for (const source of sources) targets.set(source.definition.name, immutable({ id: identity(source.definition.name),
    version, kind: 'step', definition: source.definition,
    ...(source.port === undefined ? {} : { port: source.port }) } satisfies Target))
  return Object.freeze(nodes.map(({ source, model }) => new Routine(source, model, composition,
    source.tools.map(id => ({ target: targets.get(id)!, permissions: granted(id) })),
    granted(source.definition.name), policies.get(source.definition.name), source.context?.summary
      ? { target: targets.get(source.context.summary)!, permissions: granted(source.context.summary) } : undefined,
    identity(source.definition.name))))
}
