import { immutable, type Json } from '../machine/memory/value.ts'
import { reference, isReference, type Reference } from '../machine/memory/memory.ts'
import type { PendingValue } from '../machine/memory/link.ts'
import { bundleLimits } from '../machine/memory/bundle.ts'
import { parseSource, readInstructions, readRoutine, readCode, isCallable, type SourceDefinition } from './parse.ts'

export type Source = Readonly<{ path: string; content: string }>
export type CompiledSource = Readonly<{ source: SourceDefinition; references: readonly Reference[] }>
type Part = string | Readonly<{ name: string }>

// Source declarations and authored calls resolve the same names. Code bodies
// remain literal, so a local call keeps working after its tools are qualified.
export function resolveName(name: string, names: ReadonlySet<string>, from?: string, external: readonly string[] = []): string {
  if (!name.includes('.') && from?.includes('.')) {
    const local = from.slice(0, from.lastIndexOf('.') + 1) + name
    if (names.has(local)) return local
  }
  if (names.has(name) || external.includes(name)) return name
  const found = name.includes('.') ? [] : [...names].filter(id => id.split('.').at(-1) === name)
  if (found.length === 1) return found[0]!
  throw new Error(found.length ? `Ambiguous source reference: ${name}; use ${found.sort().join(' or ')}` : `Unresolved source reference: ${name}`)
}

export function readCompiledSource(value: Json): CompiledSource {
  const data = immutable(value) as CompiledSource
  if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).sort().join() !== 'references,source'
    || !data.source || typeof data.source !== 'object' || Array.isArray(data.source)
    || !Array.isArray(data.references) || data.references.some(ref => !isReference(ref))
    || new Set(data.references.map(ref => ref.$ref)).size !== data.references.length) throw new Error('Invalid compiled source')
  return immutable({ source: 'model' in data.source ? readRoutine(data.source)
    : 'code' in data.source ? readCode(data.source) : readInstructions(data.source), references: data.references })
}

export class Compiler {
  readonly #sources = new Map<string, Readonly<{ path: string; definition: SourceDefinition }>>()

  constructor(sources: readonly Source[]) {
    let bytes = 0
    for (const source of sources) {
      bytes += new TextEncoder().encode(source.content).length
      if (bytes > bundleLimits.bytes || this.#sources.size >= bundleLimits.values) throw new Error('Source limit exceeded')
      let definition: SourceDefinition
      try { definition = parseSource(source.content) }
      catch (error) { throw new Error(`${source.path}: ${error instanceof Error ? error.message : 'Invalid source'}`) }
      const name = definition.definition.name
      if (this.#sources.has(name)) throw new Error(`Duplicate routine or instruction name: ${name} (${this.#sources.get(name)!.path}, ${source.path})`)
      this.#sources.set(name, Object.freeze({ path: source.path, definition }))
    }
  }

  compile(entry: string | null, exports: readonly string[], external: readonly string[]): Readonly<{
    entry: string | null; routines: readonly string[]; exports: readonly string[]; requirements: readonly string[];
    values: ReadonlyMap<string, PendingValue>
  }> {
    if (external.some(id => this.#sources.has(id))) throw new Error('Source and external binding IDs collide')
    const names = new Set(this.#sources.keys())
    const resolve = (name: string, from?: string): string => {
      try { return resolveName(name, names, from, external) }
      catch (error) { throw new Error(`${error instanceof Error ? error.message : 'Invalid source reference'}${from ? ` in ${this.#sources.get(from)!.path}` : ''}`) }
    }
    const source = (name: string): SourceDefinition => {
      const found = this.#sources.get(name)
      if (!found) throw new Error(`Reference requires a source definition: ${name}`)
      return found.definition
    }
    const expanded = new Map<string, readonly Part[]>()
    const expand = (name: string, stack: readonly string[]): readonly Part[] => {
      if (stack.includes(name)) throw new Error(`Instruction inclusion cycle: ${[...stack, name].join(' -> ')}`)
      if (stack.length >= 128) throw new Error('Source dependency depth exceeds 128 levels')
      if (expanded.has(name)) return expanded.get(name)!
      const parts: Part[] = []
      let size = 0, fence: { character: string; length: number } | undefined
      const append = (part: Part) => {
        size += typeof part === 'string' ? new TextEncoder().encode(part).length : part.name.length
        if (size > bundleLimits.bytes) throw new Error(`Expanded instructions exceed bundle byte limit: ${name}`)
        parts.push(part)
      }
      const definition = source(name)
      if ('code' in definition) throw new Error('JavaScript source cannot be included as instructions')
      const lines = definition.instructions.split('\n')
      for (const [index, line] of lines.entries()) {
        if (index) append('\n')
        const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
        if (fence) {
          append(line)
          if (marker && marker[1]![0] === fence.character && marker[1]!.length >= fence.length && !marker[2]!.trim()) fence = undefined
          continue
        }
        if (marker) { fence = { character: marker[1]![0]!, length: marker[1]!.length }; append(line); continue }
        const include = /^ {0,3}\{\{\s*([^{}\r\n]+?)\s*\}\}[ \t]*\r?$/.exec(line)
        if (include) {
          const target = resolve(include[1]!, name)
          for (const part of expand(target, [...stack, name])) append(part)
          continue
        }
        let start = 0, cursor = 0
        while (cursor < line.length) {
          if (line[cursor] === '\\') { cursor += 2; continue }
          if (line[cursor] === '`') {
            const ticks = /^`+/.exec(line.slice(cursor))![0]
            let end = cursor + ticks.length
            while ((end = line.indexOf('`', end)) >= 0) {
              const close = /^`+/.exec(line.slice(end))![0]
              if (close.length === ticks.length) break
              end += close.length
            }
            cursor = end < 0 ? cursor + ticks.length : end + ticks.length
            continue
          }
          if (line.startsWith('[[', cursor)) {
            const end = line.indexOf(']]', cursor + 2)
            if (end < 0) throw new Error(`Unclosed source reference in ${this.#sources.get(name)!.path}`)
            const target = resolve(line.slice(cursor + 2, end).trim(), name)
            source(target)
            append(line.slice(start, cursor))
            append({ name: target })
            cursor = end + 2
            start = cursor
          } else cursor++
        }
        append(line.slice(start))
      }
      expanded.set(name, Object.freeze(parts))
      return parts
    }
    const selected = new Set<string>(), values = new Map<string, PendingValue>(), requirements = new Set<string>()
    const compile = (name: string): SourceDefinition => {
      const definition = source(name), parts = 'code' in definition ? [] : expand(name, [])
      const dependencies = [...new Set(parts.flatMap(part => typeof part === 'string' ? [] : [part.name]))].sort()
      for (const dependency of dependencies) selected.add(dependency)
      const normalized = 'model' in definition ? readRoutine({ ...definition,
        tools: definition.tools.map(id => resolve(id, name)),
        ...(definition.context?.summary ? { context: { ...definition.context, summary: resolve(definition.context.summary, name) } } : {}),
      }) : 'code' in definition ? readCode({ ...definition, tools: definition.tools.map(id => resolve(id, name)) }) : definition
      values.set(name, { dependencies, value: addresses => {
        let size = 0
        const instructions = parts.map(part => {
          const metadata = typeof part === 'string' ? undefined : source(part.name).definition
          const text = typeof part === 'string' ? part
            : `${metadata!.name} — ${metadata!.description.replace(/\s+/g, ' ')} (reference: ${addresses.get(part.name)!})`
          size += new TextEncoder().encode(text).length
          if (size > bundleLimits.bytes) throw new Error(`Expanded instructions exceed bundle byte limit: ${name}`)
          return text
        }).join('')
        return immutable({ source: 'code' in normalized ? normalized : { ...normalized, instructions },
          references: [...new Set(addresses.values())].sort().map(reference) })
      } })
      return normalized
    }
    let resolvedEntry: string | null
    try { resolvedEntry = entry === null ? null : resolve(entry) }
    catch (error) { throw new Error(`Assembly entry: ${error instanceof Error ? error.message : 'Invalid source reference'}`) }
    if (resolvedEntry !== null && this.#sources.has(resolvedEntry)) {
      if (!isCallable(source(resolvedEntry))) throw new Error('Assembly entry requires a callable routine')
      selected.add(resolvedEntry)
    }
    const exposed = exports.map(name => resolve(name))
    if (new Set(exposed).size !== exposed.length) throw new Error('Duplicate source exports')
    for (const name of exposed) { source(name); selected.add(name) }
    // Iteration observes newly selected dependencies; call cycles need no recursive hashes.
    for (const name of selected) {
      const definition = compile(name)
      if (isCallable(definition)) for (const dependency of [...definition.tools,
        ...('context' in definition && definition.context?.summary ? [definition.context.summary] : [])]) {
        if (!this.#sources.has(dependency)) { requirements.add(dependency); continue }
        if (!isCallable(source(dependency))) throw new Error(`Routine dependency is not callable: ${dependency}`)
        selected.add(dependency)
      }
    }
    return Object.freeze({ entry: resolvedEntry,
      routines: Object.freeze([...selected].filter(name => isCallable(source(name))).sort()),
      exports: Object.freeze([...exposed].sort()), requirements: Object.freeze([...requirements].sort()), values })
  }
}
