import {parseYaml} from '../utils/yaml.ts'
import {immutable, type Json} from '../machine/memory/value.ts'

// This node exists only while reading YAML. Authored objects cannot impersonate
// a tag, and neither runtime definitions nor JSON Schema receive tagged nodes.
class ContentReference {
  readonly name: string
  constructor(name: string) {
    if (!name.trim() || name.trim() !== name) throw new Error('!ref requires a nonempty source name without surrounding whitespace')
    this.name = name
  }
}

export type SourceReference = Readonly<{name: string; path: readonly (string | number)[]}>

export function readFrontmatter(text: string): {value: Json; references: readonly SourceReference[]} {
  const raw = parseYaml(text, 'Invalid native source YAML', {'!ref': name => new ContentReference(name)})
  const references: SourceReference[] = []
  // Provisional values must not collide with authored literals (including a
  // literal source name beside its !ref in enum). Final validation runs linked.
  const strings = new Set<string>(), pending: unknown[] = [raw]
  while (pending.length) {
    const value = pending.pop()
    if (typeof value === 'string') strings.add(value)
    else if (value !== null && typeof value === 'object') for (const child of Object.values(value)) pending.push(child)
  }
  let sequence = 0
  type Mode = 'literal' | 'expression' | 'cases'
  const visit = (value: unknown, path: readonly (string | number)[], mode: Mode): unknown => {
    if (value instanceof ContentReference) {
      if (!['input','output'].includes(String(path[0])) && !(path[0] === 'next' && path[1] === 'input')) {
        throw new Error('!ref is a data value: use it in input/output schemas or next.input')
      }
      // Frontmatter input/output become callable definition fields. In a native
      // value expression the linked address is a literal, never a JSONPath.
      const target = path[0] === 'next' ? path : ['definition', ...path]
      references.push({name: value.name, path: mode === 'expression' ? [...target, '$literal'] : target})
      let provisional: string
      do { provisional = `!ref:${sequence++}` } while (strings.has(provisional))
      return mode === 'expression' ? {$literal: provisional} : provisional
    }
    if (Array.isArray(value)) return value.map((item, index) => visit(item, [...path, index], mode))
    if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => {
      const child: Mode = path.length === 1 && path[0] === 'next' && key === 'input' || mode === 'cases' ? 'expression'
        : mode === 'expression' && Object.hasOwn(value, '$literal') ? 'literal'
          : mode === 'expression' && Object.hasOwn(value, 'select') ? key === 'cases' ? 'cases' : 'literal' : mode
      return [key, visit(item, [...path, key], child)]
    }))
    return value
  }
  return {value: immutable(visit(raw, [], 'literal')) as Json, references: immutable(references)}
}

// One substitution pass for tagged values, independent of schemas and model
// classes. Positions come from the YAML reader, never from object key spelling.
export function bindReferences<T extends Json>(value: T, references: readonly SourceReference[], resolve: (name: string) => string): T {
  const bindings = new Map(references.map(item => [JSON.stringify(item.path), resolve(item.name)]))
  const visit = (value: Json, path: readonly (string | number)[]): Json => {
    const key = JSON.stringify(path)
    if (bindings.has(key)) return bindings.get(key)!
    if (Array.isArray(value)) return value.map((item, index) => visit(item, [...path, index]))
    if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value)
      .map(([key, item]) => [key, visit(item, [...path, key])]))
    return value
  }
  return visit(value, []) as T
}
