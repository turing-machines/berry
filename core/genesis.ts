import { SYSTOOLS } from './aci/vocabulary.ts'
import type { Block } from './block.ts'
import type { Line } from './tape.ts'

/**
 * Genesis: what fills a fresh machine. The only thing baked into the
 * machine is the systool interfaces — the declarations of its own
 * operations. The machine merely opens the line at its reset vector (a
 * fixed name, like a CPU's boot address); boot lands the seed directory
 * — plain files anyone can edit — on that line through the machine's own
 * gestures, in this order:
 *
 *   1. IN — each seed text file crosses to the tape as a data block, a
 *      root line of its own: bytes in the blob store, the block a reference.
 *   2. REF — the durable name "text/<name>" binds to the block just
 *      brought in.
 *   3. SET — each cell is laid holding the NAME: a file with an interface
 *      beside it becomes "tools/<name>" {value, at: "text/<name>"}; a bare
 *      text under system/ becomes the thin cell "system/<name>"
 *      {at: "text/<name>"} — the standing text resolves through the name
 *      at every fold.
 *
 * So the first agent is born the way every agent is born — by cells
 * landing on its line, the system cell making it steppable — and no line
 * is special: the birth is readable on the tape, and the seed, not the
 * machine, decides who wakes to the first word.
 *
 * The name is the seam. Editing a seed file and restarting brings it in
 * again and re-binds; every cell holds the name and follows — the same late binding
 * every tool has. The core touches a name or a key only while every write
 * of it so far is the core's own: whatever anyone else has bound or set is
 * law, and boot never overrides it.
 */

/**
 * One seed cell, as the composition root read it from disk. The key is the
 * file's seed-relative path minus its extension; a .json file is the cell's
 * interface value; any other file is the text, carried the way sys_in carries
 * bytes. A key may own both — the interface and the text it runs.
 */
export type Seed = {
  key: string
  value?: unknown
  text?: { data: string; media?: string; name?: string }
}

/** The durable name a seed text binds to: text/<the key's last segment>. */
const textName = (key: string) => `text/${key.split('/').pop()}`

/**
 * Boot. Idempotent and sovereign: each step writes only where every write
 * so far is the core's own — whatever the machine or the user has amended
 * about itself is never touched. Returns the number of blocks written.
 */
export function boot(root: Line, seed: Seed[]): number {
  const tape = root.tape
  const blobs = tape.blobs
  if (!blobs) throw new Error('boot needs a tape with a blob store — seed texts are data blocks')

  // Who wrote what, so sovereignty is decidable: cells by key, bindings by
  // name. The core may update only what it alone has written — and only
  // when the seed actually changed.
  const history = new Map<string, { by: Set<string>; latest: Block }>()
  for (const b of tape.trajectory(root.tip)) {
    if (b.type !== 'set' || typeof b.payload?.key !== 'string') continue
    const key = b.payload.key
    const h = history.get(key)
    if (h) h.by.add(b.by)
    else history.set(key, { by: new Set([b.by]), latest: b })
  }
  const writable = (key: string, same: (current: Block) => boolean): boolean => {
    const h = history.get(key)
    if (!h) return true
    return [...h.by].every((x) => x === 'core') && !same(h.latest)
  }
  const binders = new Map<string, Set<string>>()
  for (const b of tape.blocks) {
    if (b.type !== 'ref' || typeof b.payload?.name !== 'string') continue
    let s = binders.get(b.payload.name)
    if (!s) binders.set(b.payload.name, (s = new Set()))
    s.add(b.by)
  }
  const bindable = (name: string) => [...(binders.get(name) ?? [])].every((x) => x === 'core')

  // One name, one text: the projection key → text/<name> must be injective
  // over this seed, or two files would silently fight over one binding.
  const owners = new Map<string, string>()
  for (const s of seed) {
    if (!s.text) continue
    const name = textName(s.key)
    const prior = owners.get(name)
    if (prior !== undefined)
      throw new Error(`seed keys "${prior}" and "${s.key}" collide at "${name}" — one name, one text`)
    owners.set(name, s.key)
  }

  let written = 0

  // Step 0 — the machine's own cells: the systool interfaces, from code.
  for (const [name, value] of Object.entries(SYSTOOLS)) {
    const same = (b: Block) =>
      JSON.stringify(b.payload.value) === JSON.stringify(value) && b.payload.at == null
    if (!writable(`tools/${name}`, same)) continue
    root.append('set', { key: `tools/${name}`, value }, 'core')
    written++
  }

  // Step 1 — IN: each seed text whose bytes are not already what its name
  // holds crosses to the tape as a parentless data block.
  const ins: Array<{ name: string; at: string }> = []
  for (const s of seed) {
    if (!s.text) continue
    const name = textName(s.key)
    if (!bindable(name)) continue // the name is another's — their binding is law
    const { blob, size } = blobs.save(s.text.data)
    const held = tape.get(tape.names.get(name) ?? '')
    if (held?.type === 'data' && held.payload?.blob === blob) continue // unchanged
    const payload: Record<string, unknown> = { blob, size }
    if (s.text.media) payload.media = s.text.media
    if (s.text.name) payload.name = s.text.name
    const b = tape.append('data', payload, 'core', [])
    ins.push({ name, at: b.hash })
    written++
  }

  // Step 2 — REF: bind each name to the block just brought in.
  for (const p of ins) {
    root.append('ref', { name: p.name, at: p.at }, 'core')
    written++
  }

  // Step 3 — SET: lay each cell, holding the NAME so the seed stays
  // revisable by re-binding; the merge's second parent records what the
  // name resolved to at boot — exactly what sys_set writes.
  for (const s of seed) {
    const name = s.text ? textName(s.key) : undefined
    const value = s.value ?? null
    const same = (b: Block) =>
      JSON.stringify(b.payload?.value ?? null) === JSON.stringify(value) &&
      (b.payload?.at ?? undefined) === name
    if (!writable(s.key, same)) continue
    if (name) {
      const at = tape.names.get(name)
      if (!at) continue // another's name, and gone — nothing to attach
      const payload = { key: s.key, ...(s.value !== undefined ? { value: s.value } : {}), at: name }
      root.merge('set', payload, 'core', at)
    } else {
      root.append('set', { key: s.key, value }, 'core')
    }
    written++
  }

  return written
}
