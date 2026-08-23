import type { Hash } from "../tape/hash.ts"
import { idOf } from "../tape/block.ts"
import type { Tape } from "../tape/tape.ts"
import { openBundle } from "../tape/bundle.ts"
import { LEAF_BYTES, concatBytes } from "../tape/blob-store.ts"

/**
 * THE BUNDLE IN — a closure in its one byte form (tape/bundle.ts) entering
 * the machine's memory. The closure is the one unit of exchange between
 * that memory — the tape, a Merkle DAG; the machine has no disk — and the
 * world: whatever the world hands it — the image it starts from, a
 * directory folded by the shell utility, a peer's bundle — arrives as a
 * bundle and enters by the one law, IMPORT = VERIFY ∘ APPEND (I20, forced
 * under the open world): record lines verified by their own hashes at the open (a
 * line is a record only if its hash is the hash of the line), leaves
 * verified by theirs at the write; the door admits the world's STORED
 * VALUES alone — data and bytes records of world provenance (trace records
 * are the chain's own: the step's and the port's); every parent stands
 * here or travels earlier in the bundle (M3 at the far end); the whole
 * bundle commits, or nothing does. The endpoint's door (POST /closure) and
 * power-on (the image) read through here alone.
 */
export type ClosureRefusal = "bundle_undecodable" | "closure_forbidden" | "closure_broken"

/** The record region of a bundle is decoded whole (its leaves stream) — this bounds one record line and the region: the
 * one cap for the door and the start alike (a bigger world enters in parts). */
export const RECORDS_CAP = 64_000_000

export class ClosureRefused extends Error {
  readonly kind: ClosureRefusal
  constructor(kind: ClosureRefusal, message: string) {
    super(message)
    this.kind = kind
  }
}

/** The records of one bundle, committed in its order; the last is its root
 * when the bundle is one closure (leaves before roots, the root last). */
export const importBundle = async (tape: Tape, chunks: AsyncIterable<Uint8Array>, recordsCap: number): Promise<readonly Hash[]> => {
  let bundle: Awaited<ReturnType<typeof openBundle>>
  try {
    bundle = await openBundle(chunks, recordsCap)
  } catch (error) {
    throw new ClosureRefused("bundle_undecodable", `${String(error instanceof Error ? error.message : error)} — nothing committed`)
  }
  // the records are judged first — the region stands decoded before the first leaf is pulled — so a forbidden or broken
  // bundle lands nothing, leaves included: provenance, and every parent standing or traveling earlier — a descriptor's own
  // leaves excepted, which travel AFTER the records in the form and are judged once they land; then the leaves stream into
  // the store, each verified by its own hash as it is written; then the deferred leaf parents are checked, and the records
  // append, leaves before roots (M3 holds at every append)
  const traveling = new Set<string>()
  const awaited = new Map<string, number>() // a descriptor's leaf parent → the line that needs it to land
  for (const [at, draft] of bundle.records.entries()) {
    if ((draft.body.kind !== "data" && draft.body.kind !== "bytes") || draft.provenance !== "world") {
      throw new ClosureRefused("closure_forbidden", `line ${at + 1}: the door admits the world's stored values — data and bytes records of world provenance; a trace record is the chain's own — nothing committed`)
    }
    const own = new Set(draft.body.kind === "bytes" ? draft.body.chunks.map((chunk) => chunk.leaf as string) : [])
    for (const parent of draft.parents) {
      if (tape.has(parent) || traveling.has(parent as string)) continue
      if (own.has(parent as string)) awaited.set(parent as string, at + 1)
      else throw new ClosureRefused("closure_broken", `line ${at + 1} names ${parent}, which neither stands here nor travels earlier in the bundle — nothing committed`)
    }
    traveling.add(idOf(draft) as string)
  }
  for await (const leaf of bundle.leaves()) {
    if (leaf.size > LEAF_BYTES) throw new ClosureRefused("bundle_undecodable", `leaf ${leaf.leaf} claims ${leaf.size} bytes — a leaf is at most ${LEAF_BYTES}; nothing committed`)
    const pieces: Uint8Array[] = []
    for await (const piece of leaf.bytes) pieces.push(piece)
    if (tape.leaves.write(concatBytes(pieces)) !== leaf.leaf) throw new ClosureRefused("bundle_undecodable", `leaf ${leaf.leaf} does not hash to its address — nothing committed`)
  }
  for (const [leaf, line] of awaited) if (!tape.leaves.has(leaf as Hash)) throw new ClosureRefused("closure_broken", `line ${line} names leaf ${leaf}, which neither stands here nor travels in the bundle — nothing committed`)
  return bundle.records.map((draft) => tape.append(draft))
}
