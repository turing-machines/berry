import {utf8Length} from '../../utils/utf8.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {isReference, type Reference} from './reference.ts'
import type {Json} from './value.ts'
import type {ContentReader, ContentWriter} from './retained.ts'

// Content-defined boundaries apply to the data and to every index level. An
// insertion must not shift every later index page as a fixed-width vector does.
// These nodes describe storage only; text resembling a Reference stays text.
export const chunkLimits = Object.freeze({bytes: 64 * 1024 * 1024, nodes: 131072, depth: 32, leafBytes: 4096, width: 32})
export type ChunkLimits = Readonly<{bytes: number; nodes: number}>
type Part = Readonly<{ref: Reference; bytes: number}>

export function retainText(text: string, memory: Pick<ContentWriter, 'put'>, limits: ChunkLimits = chunkLimits): Reference {
  validateLimits(limits)
  if (typeof text !== 'string' || utf8Length(text) > limits.bytes) throw new Error('Content byte limit exceeded')
  let start = 0, bytes = 0, rolling = 0, nodes = 0
  const parts: Part[] = []
  const put = (value: Parameters<ContentWriter['put']>[0]): Reference => {
    if (++nodes > limits.nodes) throw new Error('Content node limit exceeded')
    return memory.put(value)
  }
  for (let offset = 0; offset < text.length;) {
    const point = text.codePointAt(offset)!, units = point > 0xffff ? 2 : 1
    const size = point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4
    // Never split a UTF-16 pair, including at a forced maximum-size boundary.
    if (bytes + size > chunkLimits.leafBytes) {
      parts.push({ref: put({text: text.slice(start, offset)}), bytes})
      start = offset; bytes = 0; rolling = 0
    }
    bytes += size
    rolling = ((rolling << 1) + Math.imul(point ^ 0x9e3779b9, 0x85ebca6b)) >>> 0
    offset += units
    if (bytes >= 512 && (rolling & 1023) === 0) {
      parts.push({ref: put({text: text.slice(start, offset)}), bytes})
      start = offset; bytes = 0; rolling = 0
    }
  }
  if (start < text.length || !parts.length) parts.push({ref: put({text: text.slice(start)}), bytes})
  let level: readonly Part[] = parts
  while (level.length > 1) {
    const next: Part[] = []
    let group: Part[] = [], bytes = 0
    const flush = () => {
      next.push({ref: put({parts: group.map(part => part.ref), bytes}), bytes})
      group = []; bytes = 0
    }
    for (const part of level) {
      group.push(part); bytes += part.bytes
      if (group.length === chunkLimits.width || group.length >= 2 && (parseInt(part.ref.$ref.slice(-4), 16) & 15) === 0) flush()
    }
    if (group.length) flush()
    level = next
  }
  return level[0]!.ref
}

function validateLimits(limits: ChunkLimits): void {
  if (!Number.isSafeInteger(limits.bytes) || limits.bytes < 1 || limits.bytes > chunkLimits.bytes
    || !Number.isSafeInteger(limits.nodes) || limits.nodes < 1 || limits.nodes > chunkLimits.nodes) throw new Error('Invalid content limits')
}

export async function readText(root: Reference, memory: ContentReader, limits: ChunkLimits = chunkLimits): Promise<string> {
  const reader = decodeText(root, limits)
  let next = reader.next()
  while (!next.done) next = reader.next(await memory.get(next.value))
  return next.value
}

export function* decodeText(root: Reference, limits: ChunkLimits = chunkLimits): Generator<string, string, Json> {
  validateLimits(limits)
  const active = new Set<string>(), parts: string[] = []
  let bytes = 0, nodes = 0
  function* read(ref: Reference, depth: number): Generator<string, number, Json> {
    if (++nodes > limits.nodes) throw new Error('Content node limit exceeded')
    if (!isReference(ref) || active.has(ref.$ref) || depth > chunkLimits.depth) throw new Error('Invalid content graph')
    active.add(ref.$ref)
    try {
      const node = yield ref.$ref
      if (!isObject(node)) throw new Error('Invalid content node')
      if (hasKeys(node, ['text']) && typeof node.text === 'string') {
        const length = utf8Length(node.text)
        if (length > chunkLimits.leafBytes) throw new Error('Content leaf limit exceeded')
        if (bytes + length > limits.bytes) throw new Error('Content byte limit exceeded')
        bytes += length
        parts.push(node.text)
        return length
      }
      if (!hasKeys(node, ['bytes', 'parts']) || !Number.isSafeInteger(node.bytes) || (node.bytes as number) < 1
        || !Array.isArray(node.parts) || !node.parts.length || node.parts.length > chunkLimits.width) throw new Error('Invalid content node')
      // Check the promised expanded size before reading children. Charge every
      // occurrence too: shared DAG nodes are not free when materialized twice.
      if ((node.bytes as number) + bytes > limits.bytes) throw new Error('Content byte limit exceeded')
      let length = 0
      for (const part of node.parts) length += yield* read(part as Reference, depth + 1)
      if (length !== node.bytes) throw new Error('Invalid content size')
      return length
    } finally {active.delete(ref.$ref)}
  }
  yield* read(root, 0)
  return parts.join('')
}
