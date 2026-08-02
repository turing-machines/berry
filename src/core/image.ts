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
 * has exactly three readers: "system/" values join into the standing text,
 * "tools/" entries form the table, "view/" grounds the window. Every other
 * key is inert — the tape remembers it (config/…, whatever comes later),
 * the image ignores it. Values are not validated anywhere: a badly written
 * cell makes a bad tool, and that is its author's own error. The
 * implementation of a tool is not a field of its value — it is the cell's
 * ADDRESS (`at`, kept as written), the merge's second parent its set-time
 * pin. A cell with neither names a machine operation or a durable name.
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

/**
 * Outside input: words or bytes another actor landed on the line — what
 * earns a turn (the reactive law) and what bounds an equipment span (the
 * seal), one predicate for both. The machine's own trace (by "core") is
 * output, never input; and an author's own words and bytes are its work,
 * not input to it — pass `author` to say whose.
 */
export const input = (b: Block, author?: string): boolean =>
  (b.type === 'user' || b.type === 'data') && b.by !== 'core' && b.by !== author

/**
 * One liveness rule for a cell: a set block leaves its key alive when it
 * carries a value, an address, or a set-time pin (the merge's second
 * parent); bare of all three it is a clearing. The fold and the resolver
 * decide by this one predicate — a key the fold shows is a key an address
 * finds, always.
 */
export const alive = (b: Block): boolean => {
  const { value, at } = b.payload as { value?: unknown; at?: unknown }
  return value != null || (typeof at === 'string' && at !== '') || b.parents[1] != null
}

/**
 * An address, resolved against a chain: a line name (its live head), a
 * durable name, the key of a cell laid along the chain, or a block hash —
 * in that order; the head shadows the birth name, the live thing wins. A
 * key whose nearest set block is a clearing is absent, though its blocks
 * stay reachable by hash. One meaning everywhere: dispatch, the systools,
 * and the fold resolve alike.
 */
export function resolve(tape: TapeReader, addr: string, tip?: Hash): Hash | undefined {
  if (!addr) return undefined
  const head = tape.heads.get(addr)
  if (head) return head
  const named = tape.names.get(addr)
  if (named) return named
  for (const b of tape.chain(tip)) {
    if (b.type === 'set' && b.payload?.key === addr) return alive(b) ? b.hash : undefined
  }
  return tape.get(addr)?.hash
}

/**
 * The newest ref block binding a durable name — the seal for spawn-by-name
 * and the closing-signature check, bounded by the act that asks: only a
 * ref already on the tape BEFORE `before` can answer, never one a
 * concurrent line lands a moment later. The reader states its own waist:
 * the ordered log and one index lookup.
 */
export function binding(
  tape: { readonly blocks: readonly Block[]; indexOf(hash: Hash): number | undefined },
  name: string,
  before?: Hash,
): Hash | undefined {
  const cap = (before ? tape.indexOf(before) : undefined) ?? tape.blocks.length
  for (let i = cap - 1; i >= 0; i--) {
    const b = tape.blocks[i]!
    if (b.type === 'ref' && (b.payload as { name?: unknown } | null)?.name === name) return b.hash
  }
  return undefined
}

/**
 * What a step may call: its table — interface cells, systool cells
 * included. Declared and dispatched from one set — what the model sees
 * named is exactly what resolves, at the view and at the call alike.
 */
export type Table = Record<string, Entry>

export type Image = {
  /** "system/" cells: values joined into the system role, in the order first laid. */
  system: Map<string, string>
  /** "tools/" cells: the table this point of the tape projects, keyed by the stripped name. */
  tools: Record<string, Entry>
  /**
   * "view/" cells: the window's own region, keyed by the stripped name and
   * resolved to a block at every fold. One key today: "floor" — the block
   * the window walk grounds at (inclusive). Compaction is this cell plus a
   * summary: policy over one mechanism.
   */
  view: Map<string, Hash>
}

/**
 * The entry a tools cell produces. A full value speaks for itself. THE
 * GRANT — a reference, never a copy: a cell bare of value whose address
 * lands on another live tools cell inherits it whole — value and entry
 * point — through the one resolver, the set-time pin (the merge's second
 * parent) speaking when the address no longer does. Handing an agent the
 * caller's own cell is one set naming it: sys_set("tools/bash", at:
 * "tools/bash"). Resolution starts below the granting block — a same-key
 * grant names the PRIOR cell, never itself — and follows a grant of a
 * grant transitively: each cell speaks for what it stands on, a hop
 * budget guaranteeing termination the way resolve's no-recursion does. A
 * bare address landing on anything else stays a bare link — callable,
 * declaring nothing: the value is the caller's own knowledge, and a
 * caller may hold none.
 */
const entryOf = (tape: TapeReader, b: Block, hops: number): Entry => {
  const { value, at } = b.payload as { value?: unknown; at?: unknown }
  const attached = typeof at === 'string' && at !== '' ? at : b.parents[1]
  if (value == null && attached && hops > 0) {
    const target = resolve(tape, String(attached), b.parents[0]) ?? b.parents[1]
    const src = target ? tape.get(target) : undefined
    const sk = (src?.payload as { key?: unknown } | null)?.key
    if (src?.type === 'set' && typeof sk === 'string' && sk.startsWith('tools/') && alive(src))
      return { ...entryOf(tape, src, hops - 1), from: b.hash }
  }
  return { value: value ?? null, ...(attached ? { at: attached } : {}), from: b.hash }
}

/**
 * The text standing at a block, for a reader that needs prose: what the
 * tape speaks (a string payload, a data block's decoded bytes) — and a
 * SET block speaks its string value: a cell key is a legal address for a
 * standing text (an agent's law may live in a cell), and the fold and the
 * resolver already agree the key names its nearest set block.
 */
const textAt = (tape: TapeReader, at: Hash): string | undefined => {
  const t = tape.text(at)
  if (t !== undefined) return t
  const b = tape.get(at)
  const v = (b?.payload as { value?: unknown } | null)?.value
  return b?.type === 'set' && typeof v === 'string' ? v : undefined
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
      // The address as written, resolved by the one resolver every other
      // address goes through: a name follows, a hash pins. When it no
      // longer resolves to text, the set-time pin (the merge's second
      // parent) still speaks — an address is never silently mute.
      const addr = typeof at === 'string' && at !== '' ? at : undefined
      const target = addr ? resolve(tape, addr, b.hash) : undefined
      const text =
        (target ? textAt(tape, target) : undefined) ??
        (b.parents[1] ? textAt(tape, b.parents[1]) : undefined)
      if (text !== undefined) img.system.set(key, text)
      else img.system.delete(key)
    }
  } else if (key.startsWith('tools/')) {
    const name = key.slice('tools/'.length)
    if (!alive(b)) delete img.tools[name]
    else img.tools[name] = entryOf(tape, b, 16)
  } else if (key.startsWith('view/')) {
    const name = key.slice('view/'.length)
    if (!alive(b)) img.view.delete(name)
    else {
      // The cell carries an ADDRESS — "at" as written, or charitably a
      // string value — resolved by the one resolver at every fold; the
      // set-time pin speaks when the address no longer does.
      const addr =
        (typeof at === 'string' && at !== '' ? at : undefined) ??
        (typeof value === 'string' && value !== '' ? value : undefined)
      const target = (addr ? resolve(tape, addr, b.hash) : undefined) ?? b.parents[1]
      if (target) img.view.set(name, target)
      else img.view.delete(name)
    }
  }
}

export function foldImage(tape: TapeReader, tip?: Hash, stop?: Hash, into?: Image): Image {
  const img: Image = into ?? { system: new Map(), tools: {}, view: new Map() }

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
 * The TEXT loads from the head at `at`: a said or brought-in block IS the
 * prompt, a set head speaks through the span's system cells (per key,
 * nearest wins). The TABLE folds backward from `from` — the BINDING, the
 * act that bound this entry to the world: a declaring tools cell, or the
 * ref block that named the text for spawn. Everything its author laid
 * before binding, back to the previous outside INPUT — a callee line
 * ends at its seed, a boot line at its root, a conversation at the
 * previous foreign words or bytes — equips the agent; the machine's own
 * trace and the periphery's acts between the cells never cut the span,
 * or a fault or a button pressed mid-ritual would lobotomize the birth
 * by timing. The binding SEALS it — cells set or cleared after it never
 * reach the agent, and either order of "equip" and "say the text" works
 * — both priors are true by construction. With no binding (a bare hash),
 * the head anchors both.
 */
export function imageAt(
  tape: TapeReader,
  at: Hash,
  from: Hash = at,
): { text: string; tools: Record<string, Entry> } {
  const start = tape.get(at)
  if (!start) return { text: '', tools: {} }
  const anchor = tape.get(from) ?? start

  const img: Image = { system: new Map(), tools: {}, view: new Map() }
  const line: Block[] = []
  for (const b of tape.chain(anchor.hash)) {
    if (input(b, anchor.by)) break
    if (b.type === 'set' && b.by === anchor.by) line.push(b)
  }
  for (let i = line.length - 1; i >= 0; i--) cell(tape, img, line[i]!)

  const text =
    start.type === 'set'
      ? [...img.system.values()].join('\n\n')
      : (tape.text(start.hash) ?? '') // said or brought in alike: the head speaks its text
  return { text, tools: img.tools }
}
