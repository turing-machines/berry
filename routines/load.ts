import { readComposition, exportedSource } from './build.ts'
import { composeRoutines, type ImportedBinding } from './compose.ts'
import { Content } from '../machine/content.ts'
import { contentToolName, type Dependency } from './content.ts'
import { isCallable } from './parse.ts'
import { Resources } from './resources.ts'
import type { ModelCatalog } from '../machine/models/catalog.ts'
import type { BoundComposition, CompositionLoader } from '../machine/installations.ts'
import { targetOf, type Binding } from '../machine/control/step.ts'
import type { CodeRuntime } from './code.ts'
import { address, type Json } from '../machine/memory/value.ts'
import { UnavailableBinding } from '../machine/control/bindings.ts'

export function compositionLoader(catalog: ModelCatalog, ceiling: readonly string[], code?: CodeRuntime): CompositionLoader {
  const granted = Object.freeze([...ceiling])
  return (read, root, permissions, resources) => {
    if (new Set(permissions).size !== permissions.length) throw new Error('Duplicate installation permissions')
    const denied = permissions.find(id => !granted.includes(id))
    if (denied !== undefined) throw new UnavailableBinding(`Installation permission exceeds the machine grant: ${denied}`)
    const modelIds = new Set(catalog.bindings.map(binding => binding.id))
    const tools = resources.implementations.filter(binding => 'tool' in binding && !modelIds.has(binding.id) && granted.includes(binding.id))
    return loadComposition(read, root, catalog, tools, permissions, code)
  }
}

// Imports pin content, not another installation's authority. Each dependency
// binds under this receiver's grants; a diamond shares one effective binding.
export function loadComposition(read: (ref: string) => Json, root: string, catalog: ModelCatalog,
  tools: readonly Binding[], permissions: readonly string[], code?: CodeRuntime, scoped = true): BoundComposition {
  type Loaded = BoundComposition & Readonly<{ interfaces: ReadonlyMap<string, readonly Dependency[]>; readers: ReadonlySet<string> }>
  const loaded = new Map<string, Loaded>(), active = new Set<string>()
  function load(ref: string, scoped: boolean): Loaded {
    const known = loaded.get(ref)
    if (known) return known
    if (active.has(ref) || active.size >= 128) throw new Error('Composition import cycle or depth exceeds 128 levels')
    active.add(ref)
    const source = readComposition(read, ref)
    for (const id of source.definition.requirements) if (!permissions.includes(id)) throw new UnavailableBinding(`Composition requirement is not granted: ${id}`)
    const imports = new Map<string, ImportedBinding>(), dependencies = new Map<string, Binding>()
    const interfaces = new Map<string, readonly Dependency[]>()
    const reader = new Content(read, ref)
    const readers = new Set([reader.binding.id])
    imports.set('load', { binding: reader.binding, permissions: [] })
    if (source.definition.resources) {
      const binding = new Resources(read, source.definition.resources).binding()
      imports.set('read_resource', { binding, permissions: [] })
      dependencies.set(binding.id, binding)
    }
    for (const item of source.definition.imports ?? []) {
      const definition = exportedSource(readComposition(read, item.composition.$ref), item.export)
      if (!definition) throw new Error(`Import is not a public export: ${item.export}`)
      const dependency = load(item.composition.$ref, true)
      for (const id of dependency.readers) readers.add(id)
      if (isCallable(definition)) {
        const entry = dependency.exports.find(entry => entry.name === item.export)!
        const binding = dependency.bindings.find(binding => binding.id === entry.target)!
        imports.set(item.name, { binding, permissions: entry.permissions, source: definition })
      }
      for (const [ref, tools] of dependency.interfaces) {
        if (interfaces.has(ref) && address(interfaces.get(ref)) !== address(tools)) throw new Error('Ambiguous imported content interface')
        interfaces.set(ref, tools)
        for (const tool of tools) {
          const binding = dependency.bindings.find(binding => binding.id === tool.target.id)!
          const name = contentToolName(tool.target)
          if (imports.has(name) && imports.get(name)!.binding.id !== binding.id) throw new Error('Conflicting imported content binding')
          imports.set(name, { binding, permissions: tool.permissions })
        }
      }
      for (const binding of dependency.bindings) dependencies.set(binding.id, binding)
    }
    const names = source.routines.map(routine => routine.definition.name)
    const granted = [...new Set([...permissions, ...(scoped ? names : []),
      ...[...imports.values()].flatMap(item => [item.binding.id, ...item.permissions])])]
    const routines = source.routines.length ? composeRoutines(source.routines, catalog, tools,
      granted, new Map(), scoped, imports, code, { reader, sources: source.sources, interfaces, readers }) : []
    const used = new Set(routines.flatMap(routine => routine.permissions))
    const bindings = [...tools, ...catalog.bindings].filter(binding => used.has(binding.id))
    bindings.push(...dependencies.values(), ...routines.map(routine => routine.binding))
    if (used.has(reader.binding.id)) bindings.push(reader.binding)
    const boundInterfaces = routines[0]?.content?.interfaces
    for (const [ref, tools] of boundInterfaces ?? []) interfaces.set(ref, tools)
    for (const [ref, value] of boundInterfaces ? [] : source.sources) {
      const selected: Dependency[] = []
      for (const name of value.source.tools ?? []) {
        const host = tools.find(binding => binding.id === name)
        const dependency = imports.get(name) ?? (host ? { binding: host, permissions: [] } : undefined)
        if (!dependency) throw new UnavailableBinding(`Content tool is unavailable: ${name}`)
        selected.push({ target: targetOf(dependency.binding), permissions: dependency.permissions })
        bindings.push(dependency.binding)
      }
      interfaces.set(ref, selected)
    }
    for (const selected of interfaces.values()) for (const dependency of selected) {
      if (bindings.some(binding => binding.id === dependency.target.id)) continue
      const binding = [...tools, reader.binding, ...[...imports.values()].map(item => item.binding)].find(binding => binding.id === dependency.target.id)
      if (!binding) throw new UnavailableBinding('Content interface has no bound implementation')
      bindings.push(binding)
    }
    const exposed = new Set([source.definition.entry, ...source.exports.map(definition => definition.definition.name)])
    const result = { interfaces, readers, bindings: [...new Map(bindings.map(binding => [binding.id, binding])).values()], exports: routines.filter(routine => exposed.has(targetOf(routine.binding).definition.name)).map(routine => ({
      name: targetOf(routine.binding).definition.name, target: routine.binding.id, permissions: routine.permissions,
      ...(source.routines.some(item => item.definition.name === targetOf(routine.binding).definition.name && 'conversation' in item && item.conversation)
        ? { conversation: true as const } : {}),
    })) }
    active.delete(ref)
    loaded.set(ref, result)
    return result
  }
  return load(root, scoped)
}
