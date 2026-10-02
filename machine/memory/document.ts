import {immutable, type Json} from './value.ts'
import {isReference, type Reference} from './memory.ts'
import type {ContentReader, ContentWriter} from './retained.ts'

// An exact JSON document over the ordinary content graph. Tagged entries keep
// business objects distinct from graph syntax. Fixed array branches share old
// prefixes without recording a growing vector of references on every append.
type Entry = readonly [0, Json] | readonly [1, Reference] | readonly [2, Reference]
type Node = Readonly<{value: Reference}> | Readonly<{object: readonly (readonly [string, Entry])[]}>
  | Readonly<{array: readonly Entry[]}> | Readonly<{concat: readonly Reference[]}>
const width = 32

function small(value: Json, remaining = 256): boolean {
  const pending = [value]
  while (pending.length && remaining >= 0) {
    const item = pending.pop()!
    if (item && typeof item === 'object') {
      for (const [key, child] of Object.entries(item)) {
        remaining -= key.length + 4
        pending.push(child)
        if (pending.length > 64) return false
      }
    } else remaining -= typeof item === 'string' ? item.length + 2 : 16
  }
  return remaining >= 0
}

export function retainDocument(value: Json, memory: ContentWriter): Reference {
  value = immutable(value)
  const entry = (value: Json): Entry => small(value) ? [0, value]
    : value === null || typeof value !== 'object' ? [2, memory.put(value)] : [1, retainDocument(value, memory)]
  let node: Node
  if (small(value) || value === null || typeof value !== 'object') node = {value: memory.put(value)}
  else if (Array.isArray(value)) {
    if (value.length <= width) return memory.put({array: value.map(entry)})
    let level: Reference[] = []
    for (let offset = 0; offset < value.length; offset += width)
      level.push(memory.put({array: value.slice(offset, offset + width).map(entry)}))
    while (level.length > width) {
      const next: Reference[] = []
      for (let offset = 0; offset < level.length; offset += width)
        next.push(memory.put({concat: level.slice(offset, offset + width)}))
      level = next
    }
    node = {concat: level}
  } else node = {object: Object.entries(value).map(([key, value]) => [key, entry(value)])}
  return memory.put(node)
}

export async function readDocument(root: Reference, memory: ContentReader): Promise<Json> {
  const active = new Set<string>()
  const read = async (ref: Reference): Promise<Json> => {
    if (!isReference(ref) || active.has(ref.$ref)) throw new Error('Invalid retained document reference')
    active.add(ref.$ref)
    try {
      const node = await memory.get(ref.$ref) as Node
      if (!node || typeof node !== 'object' || Array.isArray(node) || Object.keys(node).length !== 1)
        throw new Error('Invalid retained document node')
      if ('value' in node && isReference(node.value)) return await memory.get(node.value.$ref)
      if ('object' in node && Array.isArray(node.object)) {
        const pairs: [string, Json][] = []
        const keys = new Set<string>()
        for (const pair of node.object) {
          if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' || keys.has(pair[0]))
            throw new Error('Invalid retained document member')
          keys.add(pair[0])
          pairs.push([pair[0], await expand(pair[1])])
        }
        return Object.fromEntries(pairs)
      }
      if ('array' in node && Array.isArray(node.array) && node.array.length <= width) {
        const result: Json[] = []
        for (const item of node.array) result.push(await expand(item))
        return result
      }
      if ('concat' in node && Array.isArray(node.concat) && node.concat.length <= width) {
        const result: Json[] = []
        for (const child of node.concat) {
          const values = await read(child)
          if (!Array.isArray(values)) throw new Error('Invalid retained document array branch')
          for (const value of values) result.push(value)
        }
        return result
      }
      throw new Error('Invalid retained document node')
    } finally { active.delete(ref.$ref) }
  }
  const expand = async (entry: Entry): Promise<Json> => {
    if (!Array.isArray(entry) || entry.length !== 2) throw new Error('Invalid retained document entry')
    if (entry[0] === 0) return entry[1]
    if (entry[0] === 1) return read(entry[1])
    if (entry[0] === 2 && isReference(entry[1])) return memory.get(entry[1].$ref)
    throw new Error('Invalid retained document entry')
  }
  return immutable(await read(root))
}
