import type { Block, Hash } from './block.ts'
import type { TapeReader } from './ports.ts'

/**
 * The image: the fixed part of a context, projected from the tape, never
 * stored. It is folded from the set blocks — the cells — along a branch's first-parent
 * chain, later shadowing earlier; a merge's other parents contribute
 * content to the tape, never cells to the image. `stop` bounds the walk
 * (exclusive) — a callee's own stretch; `into` seeds the fold — entries the
 * stretch's cells shadow.
 *
 * A cell is a key and a value — nothing more. The key is a path; the fold
 * has exactly two readers: "system/" values join into the standing text,
 * "tools/" entries form the table. Every other key is inert — the tape
 * remembers it (config/…, whatever comes later), the image ignores it.
 * Values are not validated anywhere: a badly written cell makes a bad tool,
 * and that is its author's own error. The implementation of a tool is not
 * a field of its value — it is the cell block's second parent: an edge of
 * the tape. A cell with no edge names a machine operation or a durable
 * name.
 *
 * Pure functions over TapeReader — Rust: free fns over &impl TapeReader.
 */

/**
 * A table entry: the interface value as written, and the entry point when
 * attached. The entry point is an ADDRESS, kept as its author gave it: a
 * durable name follows its ref at every call — re-binding the name
 * upgrades the tool — and a block hash pins one exact text forever.
 * `from` is the declaring set block itself — the birth certificate the
 * table folds back from.
 */
export type Entry = { value: unknown; at?: string; from?: Hash }

/** Who may call: read charitably from the value; malformed means model only. */
export const visibleTo = (v: unknown, role: 'model' | 'surface'): boolean => {
  const vis = (v as { visibility?: unknown } | null)?.visibility
  return Array.isArray(vis) ? vis.map(String).includes(role) : role === 'model'
}

export type Image = {
  /** "system/" cells: values joined into the system role, in the order first laid. */
  system: Map<string, string>
  /** "tools/" cells: the table this point of the tape projects, keyed by the stripped name. */
  tools: Record<string, Entry>
}

/** Apply one set block — a cell — to an image. */
const cell = (tape: TapeReader, img: Image, b: Block): void => {
  const { key, value, at } = b.payload as { key?: unknown; value?: unknown; at?: unknown }
  if (typeof key !== 'string') return
  if (key.startsWith('system/')) {
    // A non-string value reads as its JSON — never "[object Object]". A
    // cell with no value but an address speaks the text AT that address,
    // resolved at every fold — so re-binding the name amends the standing
    // text wholesale, the same late binding every tool has.
    if (value != null) img.system.set(key, typeof value === 'string' ? value : JSON.stringify(value))
    else {
      const addr = typeof at === 'string' && at !== '' ? at : b.parents[1]
      const text = addr ? tape.text(tape.refs.get(addr) ?? addr) : undefined
      if (text !== undefined) img.system.set(key, text)
      else img.system.delete(key)
    }
  } else if (key.startsWith('tools/')) {
    const name = key.slice('tools/'.length)
    // The address as the author gave it; the merge's second parent is the
    // set-time resolution — the pin, when no address rides the payload.
    const attached = typeof at === 'string' && at !== '' ? at : b.parents[1]
    // No value and no address clears the key. No value WITH one is a bare
    // link — callable, declaring nothing: the value is the caller's own
    // knowledge, and a caller may hold none.
    if (value == null && !attached) delete img.tools[name]
    else img.tools[name] = { value: value ?? null, ...(attached ? { at: attached } : {}), from: b.hash }
  }
}

export function foldImage(tape: TapeReader, tip?: Hash, stop?: Hash, into?: Image): Image {
  const img: Image = into ?? { system: new Map(), tools: {} }

  const line: Block[] = []
  for (const b of tape.chain(tip)) {
    if (b.hash === stop) break
    if (b.type === 'set') line.push(b)
  }

  // chain() yields newest first; fold oldest first so later shadows earlier.
  for (let i = line.length - 1; i >= 0; i--) cell(tape, img, line[i]!)
  return img
}

/**
 * The code at an entry point, read charitably: a text opening with #! is
 * code as written; a chat message whose fenced block opens with #! is that
 * code dressed in prose — models say scripts this way — and the fence body
 * is what runs. Anything else returns undefined: prose, for the language
 * processor. The one decision the machine makes over a folded text.
 */
export function code(text: string): string | undefined {
  if (text.startsWith('#!')) return text
  const fence = text.match(/```[^\n]*\n(#![^]*?)```/)
  return fence ? fence[1] : undefined
}

/**
 * The image at a tape address — what loads when a call resolves there.
 * The TEXT loads from the head at `at`: a said or put block IS the
 * prompt, a set head speaks through the span's system cells (per key,
 * nearest wins). The TABLE folds backward from `from` — the BINDING, the
 * act that bound this entry to the world: a declaring tools cell, or the
 * ref block that named the text for spawn. Everything its author laid
 * before binding, back to where authorship changes (a callee line ends
 * at its seed, a boot line at its root, a conversation at the previous
 * outside input), equips the agent; the binding SEALS it — cells set or
 * cleared after it never reach the agent, and either order of "equip"
 * and "say the text" works — both priors are true by construction. With
 * no binding (a bare hash), the head anchors both.
 */
export function imageAt(
  tape: TapeReader,
  at: Hash,
  from: Hash = at,
): { text: string; tools: Record<string, Entry> } {
  const start = tape.get(at)
  if (!start) return { text: '', tools: {} }
  const anchor = tape.get(from) ?? start

  const img: Image = { system: new Map(), tools: {} }
  const line: Block[] = []
  for (const b of tape.chain(anchor.hash)) {
    if (b.by !== anchor.by) break
    if (b.type === 'set') line.push(b)
  }
  for (let i = line.length - 1; i >= 0; i--) cell(tape, img, line[i]!)

  const text =
    start.type === 'set'
      ? [...img.system.values()].join('\n\n')
      : (tape.text(start.hash) ?? '') // said or put alike: the head speaks its text
  return { text, tools: img.tools }
}
