import { compare } from '../utils/string.ts'
import { hasKeys } from '../utils/object.ts'
import { immutable, type Json } from '../machine/memory/value.ts'
import { Memory, reference, isReference, type Reference } from '../machine/memory/memory.ts'
import { exportBundle, importBundle } from '../machine/memory/bundle.ts'
import { link } from '../machine/memory/link.ts'
import { Compiler, readCompiledSource, type Source } from './compile.ts'
import { isCallable, type CallableDefinition, type SourceDefinition } from './parse.ts'

export type CompositionImport = Readonly<{ name: string; composition: Reference; export: string }>
export type BuildImport = Readonly<{ name: string; bundle: Uint8Array; export: string }>

export type CompositionDefinition = Readonly<{
  implementation: 'composition-v1'
  entry: string | null
  routines: readonly Reference[]
  exports: readonly Reference[]
  requirements: readonly string[]
  imports?: readonly CompositionImport[]
}>

export function buildComposition(sources: readonly Source[], entry: string | null, exports: readonly string[] = [],
  requirements: readonly string[] = [], imports: readonly BuildImport[] = []): Uint8Array {
  const memory = new Memory()
  const dependencies = imports.map(item => {
    if (!/^[a-zA-Z0-9_.-]{1,128}$/.test(item.name) || requirements.includes(item.name)) throw new Error('Invalid or conflicting import name')
    const imported = importBundle(item.bundle)
    const composition = readComposition(ref => imported.memory.get(ref), imported.root)
    if (!exportedRoutine(composition, item.export)) throw new Error(`Import is not a callable export: ${item.export}`)
    memory.prepare(imported.memory.closure(imported.root).map(ref => imported.memory.get(ref))).publish()
    return { name: item.name, composition: reference(imported.root), export: item.export }
  }).sort((a, b) => compare(a.name, b.name))
  if (new Set(dependencies.map(item => item.name)).size !== dependencies.length) throw new Error('Duplicate import name')
  const names = new Set(dependencies.map(item => item.name))
  const compiled = new Compiler(sources).compile(entry, exports, [...requirements, ...names])
  const addresses = link(memory, compiled.values, [...compiled.routines, ...compiled.exports])
  const root = memory.put({ implementation: 'composition-v1',
    entry: compiled.entry !== null && compiled.routines.includes(compiled.entry) ? compiled.entry : null,
    routines: compiled.routines.map(name => reference(addresses.get(name)!)),
    exports: compiled.exports.map(name => reference(addresses.get(name)!)), requirements: compiled.requirements.filter(id => !names.has(id)),
    ...(dependencies.length ? { imports: dependencies } : {}) })
  return exportBundle(memory, root)
}

export type Composition = Readonly<{
  definition: CompositionDefinition; routines: readonly CallableDefinition[]; exports: readonly SourceDefinition[]
}>

export function exportedRoutine(composition: Composition, name: string): CallableDefinition | undefined {
  if (composition.definition.entry !== name && !composition.exports.some(source => source.definition.name === name)) return undefined
  return composition.routines.find(source => source.definition.name === name)
}

export function readComposition(read: (ref: string) => Json, root: string): Composition {
  const definition = immutable(read(root)) as CompositionDefinition
  if (!definition || !hasKeys(definition, ['entry', 'exports', 'implementation', 'requirements', 'routines',
    ...(definition.imports === undefined ? [] : ['imports'])])
    || definition.implementation !== 'composition-v1'
    || definition.entry !== null && (typeof definition.entry !== 'string' || !definition.entry)
    || !Array.isArray(definition.routines) || !Array.isArray(definition.exports)
    || [...definition.routines, ...definition.exports].some(ref => !isReference(ref))
    || [definition.routines, definition.exports].some(refs => new Set(refs.map(ref => ref.$ref)).size !== refs.length)
    || !Array.isArray(definition.requirements) || definition.requirements.some(id => typeof id !== 'string' || !id)
    || new Set(definition.requirements).size !== definition.requirements.length) throw new Error('Invalid composition root')
  if (definition.imports !== undefined && (!Array.isArray(definition.imports) || !definition.imports.length
    || new Set(definition.imports.map(item => item?.name)).size !== definition.imports.length
    || definition.imports.some(item => !item || !hasKeys(item, ['composition', 'export', 'name'])
      || typeof item.name !== 'string' || !/^[a-zA-Z0-9_.-]{1,128}$/.test(item.name)
      || typeof item.export !== 'string' || !item.export || !isReference(item.composition)))) throw new Error('Invalid composition imports')
  const routines = definition.routines.map(ref => {
    const source = readCompiledSource(read(ref.$ref)).source
    if (!isCallable(source)) throw new Error('Composition routine is not callable')
    return source
  })
  const exports = definition.exports.map(ref => readCompiledSource(read(ref.$ref)).source)
  const names = new Set(routines.map(source => source.definition.name))
  if (names.size !== routines.length || definition.entry !== null && !names.has(definition.entry)
    || definition.requirements.some(id => names.has(id))) throw new Error('Invalid composition identities or entry')
  const imported = new Set((definition.imports ?? []).map(item => item.name))
  if ([...imported].some(name => names.has(name) || definition.requirements.includes(name))) throw new Error('Conflicting composition import identity')
  const required = new Set<string>()
  for (const routine of routines) for (const id of [...routine.tools,
    ...('context' in routine && routine.context?.summary ? [routine.context.summary] : [])]) {
    if (!names.has(id) && !imported.has(id)) required.add(id)
  }
  if (required.size !== definition.requirements.length || definition.requirements.some(id => !required.has(id))) throw new Error('Composition requirements do not match dependencies')
  const pending = [...definition.routines, ...definition.exports], visited = new Set<string>()
  const callable = new Set(definition.routines.map(ref => ref.$ref)), identities = new Map<string, string>()
  while (pending.length) {
    const ref = pending.pop()!.$ref
    if (visited.has(ref)) continue
    visited.add(ref)
    const compiled = readCompiledSource(read(ref)), name = compiled.source.definition.name
    if (identities.has(name) && identities.get(name) !== ref) throw new Error('Conflicting composition definition identity')
    identities.set(name, ref)
    if (isCallable(compiled.source) && !callable.has(ref)) throw new Error('Referenced routine is absent from the composition')
    pending.push(...compiled.references)
  }
  return Object.freeze({ definition, routines, exports })
}
