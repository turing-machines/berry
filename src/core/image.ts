import type { Block, Hash } from './block.ts'
import type { TapeReader } from './ports.ts'

/**
 * The image: the fixed part of a context — a small set of named regions,
 * projected from the tape, never stored. It is folded from the mount entries
 * along a branch's first-parent chain, later shadowing earlier; a merge's
 * other parents contribute content to the tape, never mounts to the image.
 * `stop` bounds the walk (exclusive) — a callee's own segment; `into` seeds
 * the fold — entries the segment's mounts shadow.
 *
 * Pure function over TapeReader — Rust: fn fold_image(&impl TapeReader, tip).
 */

/**
 * A tool descriptor as mounted by a model. A convention, not a schema the
 * kernel enforces — every field, body included, may be missing or malformed,
 * and readers must treat a malformed field as absent.
 */
export type Descriptor = {
  description?: string
  params?: Record<string, string>
  tools?: string[]
  body?: string
  /** Who may call it: "model" (a step) and/or "surface" (a screen event). Absent = model only. */
  visibility?: string[]
}

/** Visibility read charitably: a malformed field means the default — model only. */
export const visibleTo = (d: Descriptor, role: 'model' | 'surface'): boolean =>
  Array.isArray(d.visibility) ? d.visibility.map(String).includes(role) : role === 'model'

/** The body, if the descriptor has a usable one. */
export const bodyOf = (d: Descriptor): string | undefined =>
  typeof d.body === 'string' && d.body.length > 0 ? d.body : undefined

/**
 * The descriptor's tool list, read charitably: models wrap arrays in objects
 * ({"item": [...]}, sometimes nested) when a provider's schema confuses them.
 * Unwrap single-key objects until an array appears; anything else is absent.
 */
export const toolsOf = (d: Descriptor): string[] => {
  let v: unknown = d.tools
  for (let i = 0; i < 3 && v && typeof v === 'object' && !Array.isArray(v); i++) {
    const values = Object.values(v as object)
    if (values.length !== 1) break
    v = values[0]
  }
  return Array.isArray(v) ? v.map(String) : []
}

/** The dispatch rule (§6): a #! body is code, anything else prose. */
export const isCode = (d: Descriptor): boolean => bodyOf(d)?.startsWith('#!') ?? false

/** The regions the image holds today; mount admits only these. */
export const REGIONS = ['system', 'tools'] as const

export type Image = {
  /** Region "system": the entries joined into the system role, in the order first mounted. */
  system: Map<string, string>
  /** Region "tools": the descriptor table this point of the tape projects. */
  tools: Record<string, Descriptor>
}

export function foldImage(tape: TapeReader, tip?: Hash, stop?: Hash, into?: Image): Image {
  const img: Image = into ?? { system: new Map(), tools: {} }

  const line: Block[] = []
  for (const b of tape.chain(tip)) {
    if (b.hash === stop) break
    if (b.type === 'mount') line.push(b)
  }

  // chain() yields newest first; fold oldest first so later shadows earlier.
  for (let i = line.length - 1; i >= 0; i--) {
    const { region, key, value } = line[i]!.payload as {
      region: string
      key: string
      value: unknown
    }
    if (region === 'system') {
      if (value == null) img.system.delete(key)
      else img.system.set(key, String(value))
    } else if (region === 'tools') {
      // Only entries the machine can read enter the table: a non-object
      // (a string of unparsed JSON on an old tape) is not a descriptor,
      // and a table must never advertise what dispatch cannot run.
      if (value == null) delete img.tools[key]
      else if (typeof value === 'object' && !Array.isArray(value)) img.tools[key] = value as Descriptor
    }
  }
  return img
}
