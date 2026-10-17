import {toolNames, nextNames} from './links.ts'
import { compare } from '../utils/string.ts'
import { hasKeys } from '../utils/object.ts'
import { immutable, type Json } from '../machine/memory/value.ts'
import { Memory, reference, isReference, type Reference } from '../machine/memory/memory.ts'
import { exportBundle, importBundle } from '../machine/memory/bundle.ts'
import { link } from '../machine/memory/link.ts'
import { Compiler, readCompiledSource, type Source, type CompiledSource } from './compile.ts'
import { isRoutine, type RoutineDefinition, type SourceDefinition } from './definition.ts'
import { buildContentResources, readContentResources, type ContentResource, type ContentResourceData } from '../machine/content-resources.ts'
import { readInterfaces, type InterfaceOffer } from '../machine/interfaces.ts'
import {packageContent} from '../machine/package.ts'
import {InstructionTemplate} from './template.ts'

export type CompositionImport = Readonly<{ name: string }> & (Readonly<{ composition: Reference; export: string }> | Readonly<{ content: Reference }>)
export type BuildImport = Readonly<{ name: string; bundle: Uint8Array; export?: string }>

export type CompositionDefinition = Readonly<{
  implementation: 'composition-v1'
  entry: string | null
  routines: readonly Reference[]
  exports: readonly Reference[]
  requirements: readonly string[]
  imports?: readonly CompositionImport[]
  resources?: readonly ContentResource[]
  interfaces?: readonly InterfaceOffer[]
}>

export function buildComposition(sources: readonly Source[], entry: string | null, exports: readonly string[] = [],
  requirements: readonly string[] = [], imports: readonly BuildImport[] = [], resources: readonly ContentResourceData[] = [], interfaces: readonly InterfaceOffer[] = []): Uint8Array {
  if (!Array.isArray(interfaces)) throw new Error('Interfaces must be an array')
  const memory = new Memory()
  if (['load', 'load_tool'].some(name => requirements.includes(name) || imports.some(item => item.name === name))) throw new Error('Native content Tool identity is reserved')
  const importedSources = new Map<string, { ref: string; source?: SourceDefinition }>()
  const retained = buildContentResources(memory, resources)
  if (retained.length && (requirements.includes('read_resource') || imports.some(item => item.name === 'read_resource'))) throw new Error('Conflicting resource tool identity')
  const dependencies = imports.map(item => {
    if (!/^[a-zA-Z0-9_.-]{1,128}$/.test(item.name) || requirements.includes(item.name)) throw new Error('Invalid or conflicting import name')
    const imported = importBundle(item.bundle)
    memory.prepare(Array.from(imported.memory.closure(imported.root), ref => imported.memory.get(ref))).publish()
    if (item.export === undefined) {
      importedSources.set(item.name, {ref: imported.root})
      return {name: item.name, content: reference(imported.root)}
    }
    const content = packageContent(ref => imported.memory.get(ref), imported.root)
    const composition = readComposition(ref => imported.memory.get(ref), content.root)
    const ref = exportedReference(composition, item.export)
    if (!ref) throw new Error(`Import is not a public export: ${item.export}`)
    importedSources.set(item.name, { ref, source: composition.sources.get(ref)!.source })
    return { name: item.name, composition: reference(content.root), export: item.export }
  }).sort((a, b) => compare(a.name, b.name))
  if (new Set(dependencies.map(item => item.name)).size !== dependencies.length) throw new Error('Duplicate import name')
  const names = new Set(dependencies.map(item => item.name))
  names.add('load')
  if (retained.length) names.add('read_resource')
  const compiled = new Compiler(sources).compile(entry, exports, [...requirements, ...names], importedSources)
  if ([...compiled.routines, ...compiled.exports].some(name => name === 'load' || name === 'load_tool' || retained.length && name === 'read_resource')) throw new Error('Source and native content Tool identities collide')
  const addresses = link(memory, compiled.values, [...compiled.routines, ...compiled.exports])
  const root = memory.put({ implementation: 'composition-v1',
    entry: compiled.entry !== null && compiled.routines.includes(compiled.entry) ? compiled.entry : null,
    routines: compiled.routines.map(name => reference(addresses.get(name)!)),
    exports: compiled.exports.map(name => reference(addresses.get(name)!)), requirements: compiled.requirements.filter(id => !names.has(id)),
    ...(dependencies.length ? { imports: dependencies } : {}), ...(retained.length ? { resources: retained } : {}),
    ...(interfaces.length ? {interfaces: readInterfaces(interfaces)} : {}) })
  if (interfaces.length) readComposition(ref => memory.get(ref), root)
  return exportBundle(memory, root)
}

export type Composition = Readonly<{
  definition: CompositionDefinition; routines: readonly RoutineDefinition[]; exports: readonly SourceDefinition[];
  sources: ReadonlyMap<string, CompiledSource>
}>

export function exportedReference(composition: Composition, name: string): string | undefined {
  return [...composition.sources].find(([ref, value]) => value.source.definition.name === name
    && (composition.definition.exports.some(item => item.$ref === ref) || composition.definition.entry === name))?.[0]
}

export function readCompositionDefinition(value: Json): CompositionDefinition {
  const definition = immutable(value) as CompositionDefinition
  if (!definition || !hasKeys(definition, ['entry', 'exports', 'implementation', 'requirements', 'routines',
    ...(definition.imports === undefined ? [] : ['imports']), ...(definition.resources === undefined ? [] : ['resources']), ...(definition.interfaces === undefined ? [] : ['interfaces'])])
    || definition.implementation !== 'composition-v1'
    || definition.entry !== null && (typeof definition.entry !== 'string' || !definition.entry)
    || !Array.isArray(definition.routines) || !Array.isArray(definition.exports)
    || [...definition.routines, ...definition.exports].some(ref => !isReference(ref))
    || [definition.routines, definition.exports].some(refs => new Set(refs.map(ref => ref.$ref)).size !== refs.length)
    || !Array.isArray(definition.requirements) || definition.requirements.some(id => typeof id !== 'string' || !id)
    || new Set(definition.requirements).size !== definition.requirements.length) throw new Error('Invalid composition root')
  if (definition.imports !== undefined && (!Array.isArray(definition.imports) || !definition.imports.length
    || new Set(definition.imports.map(item => item?.name)).size !== definition.imports.length
    || definition.imports.some(item => !item || !hasKeys(item, 'content' in item ? ['content', 'name'] : ['composition', 'export', 'name'])
      || typeof item.name !== 'string' || !/^[a-zA-Z0-9_.-]{1,128}$/.test(item.name)
      || ('content' in item ? !isReference(item.content) : typeof item.export !== 'string' || !item.export || !isReference(item.composition))))) throw new Error('Invalid composition imports')
  return definition
}

// A composition is a pure function of the content its root addresses, and
// History admits a value only with its complete content closure. One process
// reads each root once for every machine that holds it: a hit tells a caller
// only that it holds exactly this content, which it already does.
const compositions = new Map<string, Composition>()
const compositionCacheSize = 64

export function readComposition(read: (ref: string) => Json, root: string): Composition {
  const known = compositions.get(root)
  if (known) {
    read(root)
    compositions.delete(root); compositions.set(root, known)
    return known
  }
  const composition = composeAt(read, root)
  compositions.set(root, composition)
  if (compositions.size > compositionCacheSize) compositions.delete(compositions.keys().next().value!)
  return composition
}

function composeAt(read: (ref: string) => Json, root: string): Composition {
  const definition = readCompositionDefinition(read(root))
  const routines = definition.routines.map(ref => {
    const source = readCompiledSource(read(ref.$ref)).source
    if (!isRoutine(source)) throw new Error('Composition routine is not callable')
    return source
  })
  const exports = definition.exports.map(ref => readCompiledSource(read(ref.$ref)).source)
  const names = new Set(routines.map(source => source.definition.name))
  if (names.size !== routines.length || definition.entry !== null && !names.has(definition.entry)
    || definition.requirements.some(id => names.has(id))) throw new Error('Invalid composition identities or entry')
  const imported = new Set(['load', ...(definition.imports ?? []).map(item => item.name)])
  if (['load', 'load_tool'].some(name => definition.requirements.includes(name) || definition.imports?.some(item => item.name === name))) throw new Error('Native content Tool identity is reserved')
  const foreign = new Set((definition.imports ?? []).map(item => {
    if ('content' in item) { read(item.content.$ref); return item.content.$ref }
    const root = read(item.composition.$ref) as CompositionDefinition
    const ref = [...root.exports, ...root.routines].find(ref => {
      const name = readCompiledSource(read(ref.$ref)).source.definition.name
      return name === item.export && (root.entry === name || root.exports.some(item => item.$ref === ref.$ref))
    })
    if (!ref) throw new Error(`Import is not a public export: ${item.export}`)
    return ref.$ref
  }))
  const resources = definition.resources === undefined ? [] : readContentResources(read, definition.resources)
  if (definition.resources !== undefined) {
    if (imported.has('read_resource')) throw new Error('Conflicting resource tool identity')
    imported.add('read_resource')
  }
  if ([...imported].some(name => names.has(name) || definition.requirements.includes(name))) throw new Error('Conflicting composition import identity')
  const required = new Set<string>(), sources = new Map<string, CompiledSource>()
  const pending = [...definition.routines, ...definition.exports]
  const callable = new Set(definition.routines.map(ref => ref.$ref)), identities = new Map<string, string>()
  while (pending.length) {
    const ref = pending.pop()!.$ref
    if (foreign.has(ref) && !definition.routines.some(item => item.$ref === ref) && !definition.exports.some(item => item.$ref === ref)) continue
    if (sources.has(ref)) continue
    const compiled = readCompiledSource(read(ref)), name = compiled.source.definition.name
    if (identities.has(name) && identities.get(name) !== ref) throw new Error('Conflicting composition definition identity')
    identities.set(name, ref)
    sources.set(ref, compiled)
    if (isRoutine(compiled.source) && !callable.has(ref)) throw new Error('Referenced routine is absent from the composition')
    for (const id of [...toolNames(compiled.source), ...nextNames('next' in compiled.source ? compiled.source.next : undefined), ...('compaction' in compiled.source && compiled.source.compaction?.summary ? [compiled.source.compaction.summary] : [])]) {
      if (definition.imports?.some(item => item.name === id && 'content' in item)) throw new Error('Content import is not callable: ' + id)
      if (!names.has(id) && !imported.has(id)) required.add(id)
    }
    if ('model' in compiled.source) for (const id of new InstructionTemplate(compiled.source.instructions).dependencies) required.add(id)
    pending.push(...compiled.references)
  }
  const guidance = new Set([...sources.values()].filter(value => !isRoutine(value.source)).map(value => value.source.definition.name))
  if ([...guidance].some(name => imported.has(name) || definition.requirements.includes(name))) throw new Error('Conflicting instruction identity')
  if (required.size !== definition.requirements.length || definition.requirements.some(id => !required.has(id))) throw new Error('Composition requirements do not match dependencies')
  if (definition.interfaces !== undefined) {
    const publicSources = [...exports, ...routines.filter(source => source.definition.name === definition.entry)]
    for (const offer of readInterfaces(definition.interfaces)) {
      if (!resources.some(resource => resource.uri === offer.index)) throw new Error('Interface index requires a packaged resource')
      if (offer.entry !== undefined && !publicSources.some(source => isRoutine(source) && source.definition.name === offer.entry)) throw new Error('Interface association requires a public callable export')
      for (const action of offer.actions) {
        if (action.access?.input && !publicSources.some(source => source.definition.name === offer.entry && isRoutine(source) && source.port?.input)) throw new Error('Interface input access requires an associated input port')
        const handler = publicSources.find(source => source.definition.name === action.entry)
        if (!handler || !isRoutine(handler) || 'conversation' in handler && handler.conversation) throw new Error('Interface action requires a finite public callable export')
      }
    }
  }
  return Object.freeze({ definition, routines: Object.freeze(routines), exports: Object.freeze(exports), sources })
}
