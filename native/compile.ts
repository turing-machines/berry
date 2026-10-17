import {utf8Length} from '../utils/utf8.ts'
import {bindReferences, type SourceReference} from './references.ts'
import {toolNames, nextNames, mapNext, mapTools} from './links.ts'
import { resolveName } from './names.ts'
import { hasKeys, isObject } from '../utils/object.ts'
import { immutable, type Json } from '../machine/memory/value.ts'
import { reference, isReference, type Reference } from '../machine/memory/memory.ts'
import type { PendingValue } from '../machine/memory/link.ts'
import { bundleLimits } from '../machine/memory/bundle.ts'
import { parseSource, readInstructions, readModelRoutine, readCodeRoutine, moduleImports } from './parse.ts'
import { isRoutine, type SourceDefinition } from './definition.ts'
import { moduleName } from '../machine/code.ts'
import { InstructionTemplate } from './template.ts'

export type Source = Readonly<{ path: string; content: string }>
export type CompiledSource = Readonly<{ source: SourceDefinition; references: readonly Reference[] }>
type Part = string | Readonly<{ name: string }>

export function readCompiledSource(value: Json): CompiledSource {
  const data = immutable(value) as CompiledSource
  if (!isObject(data) || !hasKeys(data, ['references', 'source'])
    || !isObject(data.source)
    || !Array.isArray(data.references) || data.references.some(ref => !isReference(ref))
    || new Set(data.references.map(ref => ref.$ref)).size !== data.references.length) throw new Error('Invalid compiled source')
  if ('code' in data.source && moduleImports(data.source.code).length && data.source.module === undefined) throw new Error('Compiled code requires its captured module closure')
  return immutable({ source: 'model' in data.source ? readModelRoutine(data.source)
    : 'code' in data.source ? readCodeRoutine(data.source) : readInstructions(data.source), references: data.references })
}

export class Compiler {
  readonly #sources = new Map<string, Readonly<{ path: string; definition: SourceDefinition; references: readonly SourceReference[] }>>()

  constructor(sources: readonly Source[]) {
    let bytes = 0
    if (sources.length > bundleLimits.values) throw new Error('Source limit exceeded')
    const errors: string[] = []
    const modules = new Map<string, string>()
    for (const source of sources) if (/\.(?:m?js)$/.test(source.path)) {
      const name = moduleName(source.path)
      if (modules.has(name)) throw new Error('Duplicate module source: ' + name)
      modules.set(name, source.content)
    }
    let omitted = 0
    const report = (message: string) => {
      if (errors.length < 16) errors.push(message.length > 1024 ? message.slice(0, 1024) + ' [diagnostic truncated]' : message)
      else omitted++
    }
    for (const source of sources) {
      bytes += utf8Length(source.content)
      if (bytes > bundleLimits.bytes || this.#sources.size >= bundleLimits.values) throw new Error('Source limit exceeded')
      if (/\.(?:m?js)$/.test(source.path)) continue
      let definition: SourceDefinition
      const references: SourceReference[] = []
      try {
        definition = parseSource(source.content, references)
        if ('code' in definition && moduleImports(definition.code).length) {
          const main = moduleName(source.path), retained: Record<string, string> = Object.create(null)
          const pending = [[main, definition.code]]
          while (pending.length) {
            const [name, body] = pending.pop()!
            for (const specifier of moduleImports(body!)) {
              const target = moduleName(specifier, name)
              if (target === main || Object.hasOwn(retained, target)) continue
              const text = modules.get(target)
              if (text === undefined) throw new Error('Module is not supplied in sources: ' + target)
              retained[target] = text
              pending.push([target, text])
            }
          }
          definition = readCodeRoutine({...definition, module: main, modules: retained})
        }
      }
      catch (error) { report(`${source.path}: ${error instanceof Error ? error.message : 'Invalid source'}`); continue }
      const name = definition.definition.name
      if (this.#sources.has(name)) { report(`Duplicate routine or instruction name: ${name} (${this.#sources.get(name)!.path}, ${source.path})`); continue }
      this.#sources.set(name, Object.freeze({ path: source.path, definition, references: Object.freeze(references) }))
    }
    if (errors.length) throw new Error(`Invalid sources:\n${errors.join('\n')}${omitted ? `\n${omitted} additional source errors omitted.` : ''}`)
  }

  compile(entry: string | null, exports: readonly string[], external: readonly string[],
    imports: ReadonlyMap<string, Readonly<{ ref: string; source?: SourceDefinition }>> = new Map()): Readonly<{
    entry: string | null; routines: readonly string[]; exports: readonly string[]; requirements: readonly string[];
    values: ReadonlyMap<string, PendingValue>
  }> {
    if ([...imports.keys()].some(id => this.#sources.has(id))) throw new Error('Source and imported binding IDs collide')
    const names = new Set([...this.#sources.keys(), ...imports.keys()])
    const resolve = (name: string, from?: string): string => {
      try { return resolveName(name, names, from, external) }
      catch (error) { throw new Error(`${error instanceof Error ? error.message : 'Invalid source reference'}${from ? ` in ${this.#sources.get(from)!.path}` : ''}`) }
    }
    const source = (name: string): SourceDefinition => {
      const found = this.#sources.get(name)
      const definition = found?.definition ?? imports.get(name)?.source
      if (!definition) throw new Error(`Reference requires a source definition: ${name}`)
      return definition
    }
    const expanded = new Map<string, readonly Part[]>()
    const expand = (name: string, stack: readonly string[]): readonly Part[] => {
      if (stack.includes(name)) throw new Error(`Instruction inclusion cycle: ${[...stack, name].join(' -> ')}`)
      if (stack.length >= 128) throw new Error('Source dependency depth exceeds 128 levels')
      if (expanded.has(name)) return expanded.get(name)!
      const parts: Part[] = []
      let size = 0, fence: { character: string; length: number } | undefined
      const append = (part: Part) => {
        size += typeof part === 'string' ? utf8Length(part) : part.name.length
        if (size > bundleLimits.bytes) throw new Error(`Expanded instructions exceed bundle byte limit: ${name}`)
        parts.push(part)
      }
      const definition = source(name)
      if ('code' in definition) throw new Error('JavaScript source cannot be included as instructions')
      // Imported instructions are already compiled. Retain their closure through
      // the import; never reinterpret their expanded text as new source syntax.
      if (imports.has(name)) return [definition.instructions]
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
        if (include && !include[1]!.startsWith('env.') && !include[1]!.startsWith('$')) {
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
            if (!imports.has(target)) source(target)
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
      const link = (id: string, location: string): string => {
        try { return resolve(id, name) }
        catch (error) { throw new Error(`${(error as Error).message}. ${location} must name a supplied definition/import or a Tool in the build catalog. Check the declared name, import the dependency, or provide its published Tool contract to the build. Building never grants permissions.`) }
      }
      const contentNames = new Set(parts.flatMap(part => typeof part === 'string' ? [] : [part.name]))
      for (const reference of this.#sources.get(name)!.references) {
        const target = resolve(reference.name, name)
        if (!imports.has(target)) source(target)
        contentNames.add(target)
      }
      const next = 'next' in definition && definition.next !== undefined ? mapNext(definition.next, id => link(id, 'next')) : undefined
      const references = [...contentNames].sort()
      const dependencies = references.filter(name => !imports.has(name))
      for (const dependency of dependencies) selected.add(dependency)
      const links = {
        ...(definition.tools ? {tools: mapTools(definition.tools, (id, index) => link(id, `tools[${index}]`))} : {}),
        ...(next === undefined ? {} : {next}),
      }
      const normalized = 'model' in definition ? readModelRoutine({ ...definition, ...links,
        ...(definition.configure ? {configure: {...definition.configure, routine: link(definition.configure.routine, 'configure.routine')}} : {}),
        ...(definition.route ? {route: {routine: link(definition.route.routine, 'route.routine'), thread: link(definition.route.thread, 'route.thread')}} : {}),
        ...(definition.compaction?.summary ? { compaction: { ...definition.compaction, summary: resolve(definition.compaction.summary, name) } } : {}),
      }) : 'code' in definition ? readCodeRoutine({ ...definition, ...links }) : readInstructions({ ...definition, ...links })
      values.set(name, { dependencies, value: addresses => {
        let size = 0
        const instructions = parts.map(part => {
          const imported = typeof part === 'string' ? undefined : imports.get(part.name)
          const metadata = typeof part === 'string' ? undefined : imported
            ? imported.source?.definition ?? {name: part.name, description: 'Retained content', title: undefined} : source(part.name).definition
          const text = typeof part === 'string' ? part
            : `${metadata!.name}${metadata!.title ? ` (${metadata!.title})` : ''} — ${metadata!.description.replace(/\s+/g, ' ')} (reference: ${imported?.ref ?? addresses.get(part.name)!})`
          size += utf8Length(text)
          if (size > bundleLimits.bytes) throw new Error(`Expanded instructions exceed bundle byte limit: ${name}`)
          return text
        }).join('')
        const linked = bindReferences(normalized, this.#sources.get(name)!.references, id => {
          const target = resolve(id, name)
          return imports.get(target)?.ref ?? addresses.get(target)!
        })
        return readCompiledSource({ source: 'code' in linked ? linked : { ...linked, instructions },
          references: [...new Set([...addresses.values(), ...references.flatMap(name => imports.has(name) ? [imports.get(name)!.ref] : [])])].sort().map(reference) })
      } })
      return normalized
    }
    let resolvedEntry: string | null
    try { resolvedEntry = entry === null ? null : resolve(entry) }
    catch (error) { throw new Error(`Composition entry: ${error instanceof Error ? error.message : 'Invalid source reference'}`) }
    if (resolvedEntry !== null) {
      if (!this.#sources.has(resolvedEntry) || !isRoutine(source(resolvedEntry))) throw new Error('Composition entry requires a callable local definition; call imported routines through that entry')
      selected.add(resolvedEntry)
    }
    const exposed = exports.map(name => resolve(name))
    if (new Set(exposed).size !== exposed.length) throw new Error('Duplicate source exports')
    for (const name of exposed) {
      if (!this.#sources.has(name)) throw new Error('Composition exports require local definitions: ' + name)
      source(name); selected.add(name)
    }
    // Iteration observes newly selected dependencies; call cycles need no recursive hashes.
    for (const name of selected) {
      const definition = compile(name)
      // Included instructions may add runtime dependencies. They are reads,
      // never model-offered Tools or permission grants.
      if ('model' in definition) {
        const text = expand(name, []).filter((part): part is string => typeof part === 'string').join('')
        for (const dependency of new InstructionTemplate(text).dependencies) {
          if (names.has(dependency) || imports.has(dependency)) throw new Error('Runtime template reader requires an external Tool: ' + dependency)
          requirements.add(dependency)
        }
      }
      for (const dependency of [...toolNames(definition), ...nextNames('next' in definition ? definition.next : undefined),
        ...('configure' in definition && definition.configure ? [definition.configure.routine] : []),
        ...('route' in definition && definition.route ? [definition.route.routine] : []),
        ...('compaction' in definition && definition.compaction?.summary ? [definition.compaction.summary] : [])]) {
        if (imports.has(dependency) && !imports.get(dependency)!.source) throw new Error('Content import is not callable: ' + dependency)
        if (!this.#sources.has(dependency)) { requirements.add(dependency); continue }
        if (!isRoutine(source(dependency))) throw new Error(`Routine dependency is not callable: ${dependency}`)
        selected.add(dependency)
      }
    }
    return Object.freeze({ entry: resolvedEntry,
      routines: Object.freeze([...selected].filter(name => isRoutine(source(name))).sort()),
      exports: Object.freeze([...exposed].sort()), requirements: Object.freeze([...requirements].sort()), values })
  }
}
