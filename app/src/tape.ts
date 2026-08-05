import type { TapeReader } from '../../core/ports.ts'

/**
 * The display's mirror of the tape — the one secret this module keeps:
 * immutable, content-addressed truth as this client holds it, and the
 * core-shaped reader every projection runs over it. Pure data, no react,
 * no net: the connection machine (machine.ts) fills it, the renderers
 * (surface, screens, glyphs, viewers) read it — both depend down on
 * this vocabulary and never on each other.
 */

export type Block = {
  hash: string
  type: 'user' | 'assistant' | 'call' | 'result' | 'set' | 'ref' | 'data'
  payload: any
  parents: string[]
  by: string
}

export type Tool = { name: string; description: string; kind: 'code' | 'prompt' | 'systool' }

/**
 * Every block this display has seen, by hash — a module-level cache of
 * immutable, content-addressed truth. React state drives the re-renders;
 * an entry, once present, never changes.
 */
export const blockCache = new Map<string, Block>()

/**
 * The core's pure readers run over this store: ONE interpretation library
 * for the machine and every display — a projection re-deriving a core
 * predicate with its own rule is how a display comes to lie about the
 * tape. Blobs stay server-side, so text() speaks string payloads only —
 * a quote of a data block falls back to its byte head, by the same
 * spoken() the machine runs.
 */
export const tapeView: TapeReader = {
  blocks: [],
  names: new Map(),
  heads: new Map(),
  get: (hash) => blockCache.get(hash),
  *trajectory(from) {
    let cur = from ? blockCache.get(from) : undefined
    while (cur) {
      yield cur
      cur = cur.parents[0] ? blockCache.get(cur.parents[0]) : undefined
    }
  },
  text: (at) => {
    const b = blockCache.get(at)
    return typeof b?.payload === 'string' ? b.payload : undefined
  },
}
