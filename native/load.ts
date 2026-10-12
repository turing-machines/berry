import { readComposition, readCompositionDefinition, exportedReference } from './build.ts'
import { composeRoutines, type ImportedBinding } from './compose.ts'
import { Content } from '../machine/content.ts'
import {reference, references} from '../machine/memory/memory.ts'
import {closure} from '../machine/memory/closure.ts'
import {bundleLimits} from '../machine/memory/bundle.ts'
import { contentToolName, type Dependency } from './content.ts'
import { isRoutine } from './definition.ts'
import { ContentResourceReader } from '../machine/content-resources.ts'
import type {ModelCatalog} from '../machine/models/catalog.ts'
import {readInstallationConnections, type BoundComposition, type CompositionLoader, type CompositionRequirements, type InstallationConnections} from '../machine/installations.ts'
import { targetOf, type Binding } from '../machine/control/step.ts'
import type { CodeRuntime } from '../machine/code.ts'
import { address, type Json } from '../machine/memory/value.ts'
import { UnavailableBinding } from '../machine/control/bindings.ts'
import {contextManagement, type ContextManagement} from '../machine/context/policy.ts'
import {isObject} from '../utils/object.ts'
import {sessionConnections} from './session.ts'
import {toolReader} from './tool-reader.ts'
import {toolSelection} from './links.ts'
import {compare} from '../utils/string.ts'

// One preparation selects external dependencies across its complete import
// closure. Names remain authored names; authority always names actual bindings.
function selectedConnections(read: (ref: string) => Json, root: string, input?: InstallationConnections): InstallationConnections | undefined {
  const selected = readInstallationConnections(input)
  if (!selected) return undefined
  const required = new Set<string>(), local = new Set(['load', 'load_tool', 'read_resource']), visited = new Set<string>()
  const visit = (ref: string, depth: number) => {
    if (depth > 128) throw new UnavailableBinding('Composition import depth exceeds 128 levels')
    if (visited.has(ref)) return
    visited.add(ref)
    const composition = readComposition(read, ref)
    for (const id of composition.definition.requirements) required.add(id)
    for (const source of composition.sources.values()) local.add(source.source.definition.name)
    for (const item of composition.definition.imports ?? []) {
      local.add(item.name)
      if ('composition' in item) visit(item.composition.$ref, depth + 1)
    }
  }
  visit(root, 0)
  const destinations = new Set<string>()
  for (const [name, target] of Object.entries(selected)) {
    if (!required.has(name) || local.has(name)) throw new UnavailableBinding('Connection must name an unambiguous external requirement in this import closure: ' + name)
    if (local.has(target) || name !== target && Object.hasOwn(selected, target) || destinations.has(target))
      throw new UnavailableBinding('Connection destinations must be distinct real binding IDs, not local names or chained mappings: ' + target)
    destinations.add(target)
  }
  if (new Set([...required].map(name => Object.hasOwn(selected, name) ? selected[name]! : name)).size !== required.size)
    throw new UnavailableBinding('External requirements must resolve to distinct binding IDs')
  return selected
}

export function compositionLoader(management: ContextManagement, catalog: ModelCatalog, ceiling: readonly string[] | (() => readonly string[]), code?: CodeRuntime,
  environment: ReadonlyMap<string, string> = new Map()) {
  const current = typeof ceiling === 'function' ? ceiling : () => ceiling
  management = contextManagement(management)
  const snapshot = new Map(environment)
  const load = (...[read, root, permissions, resources, _expected, captures, connections]: Parameters<CompositionLoader>): BoundComposition => {
    const granted = Object.freeze([...current()])
    if (new Set(permissions).size !== permissions.length) throw new Error('Duplicate installation permissions')
    const denied = permissions.find(id => !granted.includes(id))
    if (denied !== undefined) throw new UnavailableBinding(`Installation permission exceeds the machine grant: ${denied}`)
    const modelIds = new Set(catalog.bindings.map(binding => binding.id))
    const tools = resources.filter(binding => 'tool' in binding && !modelIds.has(binding.id) && granted.includes(binding.id))
    return loadComposition(management, read, root, catalog, tools, permissions, code, true, snapshot, captures, connections)
  }
  load.describe = (...[read, root]: Parameters<NonNullable<CompositionLoader['describe']>>) => {
    const {entry, resources, interfaces} = readCompositionDefinition(read(root))
    return {...(entry === null ? {} : {entry}), ...(resources ? {resources} : {}), ...(interfaces ? {interfaces} : {})}
  }
  load.inspect = (...[read, root, resources, connections]: Parameters<NonNullable<CompositionLoader['inspect']>>): CompositionRequirements | undefined => {
    const granted = Object.freeze([...current()])
    const definition = read(root)
    if (!isObject(definition) || definition.implementation !== 'composition-v1') return undefined
    const selected = selectedConnections(read, root, connections)
    const permissions = new Map<string, CompositionRequirements['permissions'][number]>(), problems: string[] = []
    const requirements = new Map<string, string>()
    const visited = new Set<string>(), allowed = new Set(granted)
    const inspect = (ref: string, depth: number) => {
      if (depth > 128) throw new Error('Composition import depth exceeds 128 levels')
      if (visited.has(ref)) return
      visited.add(ref)
      const source = readComposition(read, ref)
      for (const name of source.definition.requirements) {
        const id = selected && Object.hasOwn(selected, name) ? selected[name]! : name
        requirements.set(name, id)
        const binding = resources.find(item => item.id === id), target = binding && targetOf(binding)
        const reason = !allowed.has(id) ? `Outside the machine’s installation permissions: ${id}`
          : !binding ? `Required capability is unavailable: ${id}` : 'tool' in binding ? binding.tool.unavailable : undefined
        permissions.set(id, {id, title: target?.definition.title ?? target?.definition.name ?? id,
          description: target?.definition.description ?? 'Required by this bundle.', available: reason === undefined, ...(reason ? {reason} : {}),
          ...(target?.delegation === undefined ? {} : {delegation: target.delegation})})
      }
      const selections = [...source.sources.values()].flatMap(item => {
        const selection = toolSelection(item.source)
        return selection === undefined ? [] : [selection]
      })
      if (selections.length) {
        const modelIds = new Set(catalog.bindings.map(binding => binding.id))
        for (const binding of resources) if ('tool' in binding && allowed.has(binding.id) && !modelIds.has(binding.id) && !permissions.has(binding.id)
          && selections.some(selection => selection === 'granted' || selection.includes(binding.id))) {
          const {definition, unavailable, delegation} = binding.tool
          permissions.set(binding.id, {id: binding.id, title: definition.title ?? definition.name,
            description: 'Eligible for on-demand selection only when included in this preparation’s permissions. ' + definition.description,
            available: unavailable === undefined, ...(unavailable ? {reason: unavailable} : {}), ...(delegation === undefined ? {} : {delegation})})
        }
      }
      for (const routine of source.routines) if ('model' in routine) {
        try {
          const needs = {tools: routine.tools.length > 0, structured_output: routine.definition.output !== undefined}
          const model = routine.model.select?.interaction === 'session'
            ? catalog.resolve(routine.model, {...needs, operation: 'generation', interaction: 'session'}, allowed)
            : routine.model.provider ? catalog.resolve(routine.model, {...needs, interaction: 'any'}, allowed)
            : catalog.resolve(routine.model, needs, allowed)
          const d = model.descriptor
          permissions.set(d.connection, {id: d.connection, title: `Model: ${d.id}`,
            description: `${d.provider} · ${d.operation}. The agent can send its context to this connection. Usage may incur charges.`, available: true})
          if ('session' in model) for (const id of sessionConnections(model.descriptor)) {
            const target = resources.find(binding => binding.id === id)
            const reason = !allowed.has(id) ? 'Outside the installation ceiling' : !target ? 'Required session connection is unavailable' : undefined
            permissions.set(id, {id, title: id, description: 'Required for admitted commands and observations of the bounded model session.',
              available: reason === undefined, ...(reason ? {reason} : {})})
          }
        } catch (error) {problems.push(`${routine.definition.title ?? routine.definition.name}: ${error instanceof Error ? error.message : 'Model connection is unavailable'}`)}
      }
      for (const imported of source.definition.imports ?? []) if ('composition' in imported) inspect(imported.composition.$ref, depth + 1)
    }
    inspect(root, 0)
    const source = readComposition(read, root)
    return {permissions: [...permissions.values()], requirements: [...requirements].map(([name, binding]) => ({name, binding})), problems,
      exports: [...new Set([source.definition.entry, ...source.exports.map(item => item.definition.name)].filter((name): name is string => name !== null))]}
  }
  return load
}

// Imports pin content, not another installation's authority. Each dependency
// binds under this receiver's grants; a diamond shares one effective binding.
export function loadComposition(management: ContextManagement, read: (ref: string) => Json, root: string, catalog: ModelCatalog,
  tools: readonly Binding[], permissions: readonly string[], code?: CodeRuntime, scoped = true,
  environment: ReadonlyMap<string, string> = new Map(), captures: ReadonlyMap<string, Json> = new Map(), connections?: InstallationConnections): BoundComposition {
  type Loaded = BoundComposition & Readonly<{ interfaces: ReadonlyMap<string, readonly Dependency[]>; readers: ReadonlySet<string>; content: Content }>
  const loaded = new Map<string, Loaded>(), active = new Set<string>()
  const capturedValues = new Map<string, Json>(), values = new Map<string, Json>()
  const selected = selectedConnections(read, root, connections)
  function load(ref: string, scoped: boolean): Loaded {
    const known = loaded.get(ref)
    if (known) return known
    if (active.has(ref) || active.size >= 128) throw new Error('Composition import cycle or depth exceeds 128 levels')
    active.add(ref)
    const source = readComposition(read, ref)
    for (const name of source.definition.requirements) {
      const id = selected && Object.hasOwn(selected, name) ? selected[name]! : name
      if (!permissions.includes(id)) throw new UnavailableBinding(`Composition requirement is not granted: ${id}`)
    }
    const imports = new Map<string, ImportedBinding>(), dependencies = new Map<string, Binding>()
    const interfaces = new Map<string, readonly Dependency[]>()
    const dynamic = new Map([...source.sources.values()].flatMap(item => {
      const selection = toolSelection(item.source)
      return selection === undefined ? [] : [[item.source.definition.name,
        toolReader(ref, item.source.definition.name, tools, permissions.filter(id => selection === 'granted' || selection.includes(id)), captures)] as const]
    }))
    const libraries = new Map((source.definition.imports ?? []).flatMap(item => 'composition' in item
      ? [[item.composition.$ref, load(item.composition.$ref, true)] as const] : []))
    // Installed Tool documentation is explicit immutable content, captured at
    // binding. No host lookup, live catalog fetch or new reader capability.
    const documented = dynamic.size ? [...new Set([...dynamic.values()].flatMap(reader => reader.permissions))] : permissions
    const documentTools = dynamic.size ? [...tools].sort((a, b) => compare(a.id, b.id)) : tools
    let documents = documentTools.flatMap(binding => 'tool' in binding && documented.includes(binding.id) && binding.tool.content ? [binding.tool.content] : [])
    // A granted Tool's documentation can be read without calling that Tool, so
    // its Target need not occur in the accepted preparation's callable bindings.
    // Reconstruct the original Content root from installed immutable snapshots;
    // matching the whole recorded root never replaces a callable Target or grant.
    const authored = address(source.routines)
    const contentRoots = new Set([...captures.values()].flatMap(value => isObject(value)
      && value.implementation === 'routine-v1' && typeof value.content === 'string' && Array.isArray(value.routines)
      && value.routines.every(item => isObject(item) && item.source !== undefined)
      && address(value.routines.map(item => (item as {source: Json}).source)) === authored ? [value.content] : []))
    const rootsFor = (items: typeof documents) => [reference(ref), ...items.map(document => reference(document.root)),
      ...[...new Set([...dynamic.values()].flatMap(reader => [...reader.values.keys()]))].sort(compare).map(reference),
      ...[...libraries.values()].map(library => reference(library.content.root))]
    const rootFor = (items: typeof documents) => {const roots = rootsFor(items); return roots.length > 1 ? address(roots) : ref}
    if (contentRoots.size && !contentRoots.has(rootFor(documents))) {
      let alternatives: (typeof documents)[] = [[]]
      for (const document of documents) {
        const versions = [...new Map([document, ...document.retained ?? []].map(item => [item.root, item])).values()]
        if (alternatives.length * versions.length > 256) throw new UnavailableBinding('Retained documentation snapshot allowance exceeded')
        alternatives = alternatives.flatMap(items => versions.map(version => [...items, version]))
      }
      const matching = alternatives.filter(items => contentRoots.has(rootFor(items)))
      if (matching.length !== 1) throw new UnavailableBinding('Retained composition documentation is unavailable or ambiguous')
      documents = matching[0]!
    }
    for (const reader of dynamic.values()) {
      for (const [ref, value] of reader.values) capturedValues.set(ref, value)
      capturedValues.set(address(reader.capture), reader.capture)
      imports.set(reader.binding.id, {binding: reader.binding, permissions: reader.permissions})
      dependencies.set(reader.binding.id, reader.binding)
      for (const [ref, value] of reader.values) values.set(ref, value)
      for (const [ref, tools] of reader.interfaces) interfaces.set(ref, tools)
    }
    for (const document of documents) for (const id of closure(document.root, id => references(document.get(id)), bundleLimits.values)) {
      const value = document.get(id)
      if (address(value) !== id) throw new Error('Tool documentation does not match its address')
      values.set(id, value)
      // The preparation owns these exact documents, including catalogs supplied
      // after machine startup. A readable value is not yet a retained value.
      capturedValues.set(id, value)
    }
    const roots = rootsFor(documents)
    const contentRoot = roots.length > 1 ? address(roots) : ref
    if (roots.length > 1) values.set(contentRoot, roots)
    const reader = new Content(id => values.has(id) ? values.get(id)! : read(id), contentRoot)
    const readers = new Set([reader.binding.id])
    for (const reader of dynamic.values()) readers.add(reader.binding.id)
    imports.set('load', { binding: reader.binding, permissions: [] })
    if (source.definition.resources) {
      const binding = new ContentResourceReader(read, source.definition.resources).binding()
      imports.set('read_resource', { binding, permissions: [] })
      dependencies.set(binding.id, binding)
    }
    for (const item of source.definition.imports ?? []) {
      if ('content' in item) continue
      const library = readComposition(read, item.composition.$ref), exported = exportedReference(library, item.export)
      if (!exported) throw new Error(`Import is not a public export: ${item.export}`)
      const definition = library.sources.get(exported)!.source
      const dependency = libraries.get(item.composition.$ref)!
      for (const id of dependency.readers) readers.add(id)
      if (isRoutine(definition)) {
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
    const retained = [...captures.values()].filter(value => isObject(value) && value.implementation === 'routine-v1' && value.content === reader.root)
    if (retained.length > 1) throw new UnavailableBinding('Ambiguous retained native construction')
    const ownConnections = selected && Object.fromEntries(source.definition.requirements.filter(name => Object.hasOwn(selected, name)).map(name => [name, selected[name]!]))
    const { routines, bindings: nativeBindings, interfaces: boundInterfaces, readers: boundReaders, capture } = composeRoutines(management, source.routines, catalog, tools,
      granted, new Map(), scoped, imports, code, {reader, sources: source.sources, interfaces, readers,
        toolReaders: new Map([...dynamic].map(([name, reader]) => [name, reader.binding.id]))}, environment, retained[0],
      ownConnections && Object.keys(ownConnections).length ? ownConnections : undefined)
    const used = new Set(routines.flatMap(routine => routine.permissions))
    const bindings = [...tools, ...catalog.bindings].filter(binding => used.has(binding.id))
    bindings.push(...dependencies.values(), ...nativeBindings)
    if (used.has(reader.binding.id)) bindings.push(reader.binding)
    for (const selected of boundInterfaces.values()) for (const dependency of selected) {
      if (bindings.some(binding => binding.id === dependency.target.id)) continue
      const binding = [...tools, reader.binding, ...[...imports.values()].map(item => item.binding)].find(binding => binding.id === dependency.target.id)
      if (!binding) throw new UnavailableBinding('Content interface has no bound implementation')
      bindings.push(binding)
    }
    const exposed = new Set([source.definition.entry, ...source.exports.map(definition => definition.definition.name)])
    capturedValues.set(address(capture), capture)
    const result = {content: reader, interfaces: boundInterfaces, readers: boundReaders, bindings: [...new Map(bindings.map(binding => [binding.id, binding])).values()], exports: routines.filter(routine => exposed.has(targetOf(routine.binding).definition.name)).map(routine => ({
      name: targetOf(routine.binding).definition.name, target: routine.binding.id, permissions: routine.permissions,
      ...(source.routines.some(item => item.definition.name === targetOf(routine.binding).definition.name && 'conversation' in item && item.conversation)
        ? { conversation: true as const } : {}),
    })) }
    active.delete(ref)
    loaded.set(ref, result)
    return result
  }
  const {content: _content, ...result} = load(root, scoped)
  return {...result, captures: [...capturedValues.values()]}
}
