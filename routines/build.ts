import { immutable, type Json } from '../machine/memory/value.ts'
import { Memory, reference, isReference, type Reference } from '../machine/memory/memory.ts'
import { exportBundle } from '../machine/memory/bundle.ts'
import { link } from '../machine/memory/link.ts'
import { Compiler, readCompiledSource, type Source } from './compile.ts'
import { readRoutine, type RoutineDefinition, type SourceDefinition } from './parse.ts'

export type CompositionDefinition = Readonly<{
  implementation: 'composition-v1'
  entry: string | null
  routines: readonly Reference[]
  exports: readonly Reference[]
  requirements: readonly string[]
}>

export function buildComposition(sources: readonly Source[], entry: string | null, exports: readonly string[] = [],
  requirements: readonly string[] = []): Uint8Array {
  const compiled = new Compiler(sources).compile(entry, exports, requirements)
  const memory = new Memory()
  const addresses = link(memory, compiled.values, [...compiled.routines, ...compiled.exports])
  const root = memory.put({ implementation: 'composition-v1',
    entry: compiled.entry !== null && compiled.routines.includes(compiled.entry) ? compiled.entry : null,
    routines: compiled.routines.map(name => reference(addresses.get(name)!)),
    exports: compiled.exports.map(name => reference(addresses.get(name)!)), requirements: compiled.requirements })
  return exportBundle(memory, root)
}

export function readComposition(read: (ref: string) => Json, root: string): Readonly<{
  definition: CompositionDefinition; routines: readonly RoutineDefinition[]; exports: readonly SourceDefinition[]
}> {
  const definition = immutable(read(root)) as CompositionDefinition
  if (!definition || Object.keys(definition).sort().join() !== 'entry,exports,implementation,requirements,routines'
    || definition.implementation !== 'composition-v1'
    || definition.entry !== null && (typeof definition.entry !== 'string' || !definition.entry)
    || !Array.isArray(definition.routines) || !Array.isArray(definition.exports)
    || [...definition.routines, ...definition.exports].some(ref => !isReference(ref))
    || [definition.routines, definition.exports].some(refs => new Set(refs.map(ref => ref.$ref)).size !== refs.length)
    || !Array.isArray(definition.requirements) || definition.requirements.some(id => typeof id !== 'string' || !id)
    || new Set(definition.requirements).size !== definition.requirements.length) throw new Error('Invalid composition root')
  const routines = definition.routines.map(ref => readRoutine(readCompiledSource(read(ref.$ref)).source))
  const exports = definition.exports.map(ref => readCompiledSource(read(ref.$ref)).source)
  const names = new Set(routines.map(source => source.definition.name))
  if (names.size !== routines.length || definition.entry !== null && !names.has(definition.entry)
    || definition.requirements.some(id => names.has(id))) throw new Error('Invalid composition identities or entry')
  const required = new Set<string>()
  for (const routine of routines) for (const id of [...routine.tools, ...(routine.context?.summary ? [routine.context.summary] : [])]) {
    if (!names.has(id)) required.add(id)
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
    if ('model' in compiled.source && !callable.has(ref)) throw new Error('Referenced routine is absent from the composition')
    pending.push(...compiled.references)
  }
  return Object.freeze({ definition, routines, exports })
}
