import type { Hash } from "./hash.ts"
import { isCanonicalAddress, addressOf, textOfBytes } from "./hash.ts"
import type { Draft } from "./block.ts"
import { decodeBlock, encodeDraft, idOf } from "./block.ts"
import type { BlobStore } from "./blob-store.ts"
import { concatBytes } from "./blob-store.ts"

/**
 * THE BUNDLE — the one byte form of a closure: a pure restatement of the
 * records with zero facts of its own. Record lines in commit order (leaves
 * before roots) — each line the record's own canonical bytes, so its
 * address IS the line's hash — then one empty line, then each LEAF the
 * sender's leaf store holds, in first-descriptor order, led by its ADDRESS
 * line and running exactly the size its chunk claims. No header, no count,
 * no manifest: identities from the lines, sizes from the descriptors,
 * presence from the leaf store — and a hole, a reorder, a byte flip, a
 * truncation or a trailing byte is UNDECODABLE, never a smaller bundle.
 * A bundle may travel without its leaves (the record region alone — a
 * text tree, a message); the receiver's append then refuses a descriptor
 * whose leaf does not stand (M3) — fetch the leaves first. The same bytes
 * are the body of the commit verb, the answer of the reading verb, a file
 * on a flash drive, a signed relay — and they STREAM.
 */

const NL = 0x0a
const NEWLINE = new Uint8Array([NL])
const utf8 = new TextEncoder()

/** The leaves a record set names, each at the size its FIRST chunk claims
 * — the one table both the writer and the reader of the form frame
 * payloads by. */
const leafSizes = (records: readonly Draft[]): ReadonlyMap<string, number> => {
  const sized = new Map<string, number>()
  for (const { body } of records) if (body.kind === "bytes") for (const chunk of body.chunks) if (!sized.has(chunk.leaf as string)) sized.set(chunk.leaf as string, chunk.size)
  return sized
}

/** The bundle, streamed: records, the empty line, the present leaves.
 * Without a leaf store, the record region alone. */
export async function* bundleOf(records: readonly Draft[], blobs?: Pick<BlobStore, "has" | "readRange">): AsyncIterable<Uint8Array> {
  for (const record of records) {
    yield encodeDraft(record)
    yield NEWLINE
  }
  yield NEWLINE
  if (blobs === undefined) return
  for (const [leaf, size] of leafSizes(records)) {
    if (!blobs.has(leaf as Hash)) continue
    yield utf8.encode(`${leaf}\n`)
    let served = 0
    for await (const chunk of blobs.readRange(leaf as Hash)) {
      served += chunk.length
      yield chunk
    }
    // the chunk claims, the bytes decide — and decide the same, or the
    // form is undecodable on the other side; refuse to emit it
    if (served !== size) throw new Error(`bundle: ${leaf} served ${served} bytes against a chunk of ${size}`)
  }
}

/** The bundle whole, in memory — the shell roads and the tests. */
export const encodeBundle = async (records: readonly Draft[], blobs?: Pick<BlobStore, "has" | "readRange">): Promise<Uint8Array> => {
  const chunks: Uint8Array[] = []
  for await (const chunk of bundleOf(records, blobs)) chunks.push(chunk)
  return concatBytes(chunks)
}

/** A byte stream read by lines and by exact counts — the bundle's two
 * framings, over chunks of any size, holding only what is unconsumed. */
class ByteReader {
  private buffer: Uint8Array = new Uint8Array(0)
  private at = 0
  private ended = false
  private readonly source: AsyncIterator<Uint8Array>

  constructor(chunks: AsyncIterable<Uint8Array>) {
    this.source = chunks[Symbol.asyncIterator]()
  }

  /** One more chunk into the buffer; false at the end of the stream. */
  private async fill(): Promise<boolean> {
    if (this.ended) return false
    const next = await this.source.next()
    if (next.done === true) {
      this.ended = true
      return false
    }
    const chunk = next.value
    if (chunk.length === 0) return true
    this.buffer = concatBytes([this.buffer.subarray(this.at), chunk])
    this.at = 0
    return true
  }

  /** A line without its newline; undefined at a clean end; a line past
   * the cap or bytes ending inside a line are undecodable. */
  async line(cap: number): Promise<Uint8Array | undefined> {
    for (;;) {
      const nl = this.buffer.indexOf(NL, this.at)
      if (nl !== -1) {
        const out = this.buffer.subarray(this.at, nl)
        this.at = nl + 1
        if (out.length > cap) throw new Error(`bundle: a line over ${cap} bytes`)
        return out
      }
      if (this.buffer.length - this.at > cap) throw new Error(`bundle: a line over ${cap} bytes`)
      if (!(await this.fill())) {
        if (this.buffer.length - this.at === 0) return undefined
        throw new Error("bundle: the bytes end inside a line")
      }
    }
  }

  /** Exactly n bytes, as chunks; bytes ending early are undecodable. */
  async *take(n: number): AsyncIterable<Uint8Array> {
    let left = n
    while (left > 0) {
      if (this.at >= this.buffer.length && !(await this.fill())) throw new Error(`bundle: the bytes end ${left} short of a leaf`)
      const chunk = this.buffer.subarray(this.at, Math.min(this.buffer.length, this.at + left))
      this.at += chunk.length
      left -= chunk.length
      yield chunk
    }
  }

  /** Everything that remains, untouched — the relay's pass-through. */
  async *rest(): AsyncIterable<Uint8Array> {
    if (this.at < this.buffer.length) yield this.buffer.subarray(this.at)
    this.buffer = new Uint8Array(0)
    this.at = 0
    for (;;) {
      const next = await this.source.next()
      if (next.done === true) return
      yield next.value
    }
  }
}

export type Leaf = Readonly<{ leaf: Hash; size: number; bytes: AsyncIterable<Uint8Array> }>

/** A bundle opened for reading: its records stand decoded (the region is
 * bounded by `recordsCap`) and its leaves follow, each framed by its
 * address line and its chunk's size — pull them in order and drain each
 * before the next. Anything that is not the form is undecodable, and
 * says so. */
export type Bundle = Readonly<{ records: readonly Draft[]; leaves: () => AsyncIterable<Leaf> }>

export const openBundle = async (chunks: AsyncIterable<Uint8Array>, recordsCap: number): Promise<Bundle> => {
  const reader = new ByteReader(chunks)
  const records: Draft[] = []
  const position = new Map<string, number>() // id → index: each record once, parents earlier
  let spent = 0
  for (;;) {
    const line = await reader.line(recordsCap)
    if (line === undefined) throw new Error("bundle: no empty line ends the record region")
    if (line.length === 0) break
    spent += line.length + 1
    if (spent > recordsCap) throw new Error(`bundle: the record region is over ${recordsCap} bytes`)
    // a record line is the record's own canonical bytes: its address is
    // the hash of the line — a flipped byte, a reordered key, a stray
    // space is not a record
    const id = addressOf(line)
    const block = decodeBlock(id, line)
    if (block === undefined) throw new Error(`bundle: line ${records.length + 1} is not a record`)
    const draft: Draft = { parents: block.parents, body: block.body, provenance: block.provenance }
    if (idOf(draft) !== id) throw new Error(`bundle: line ${records.length + 1} is not the record's canonical bytes`)
    if (position.has(id as string)) throw new Error(`bundle: line ${records.length + 1} repeats a record — each record once`)
    position.set(id as string, records.length)
    records.push(draft)
  }
  if (records.length === 0) throw new Error("bundle: no records — a closure holds at least one")
  // COMMIT ORDER is the form: a parent that travels in this bundle travels
  // before its child (a parent that does not travel is the receiver's to
  // have — the bundle may be the changed path alone)
  for (const [at, draft] of records.entries()) {
    for (const parent of draft.parents) {
      const earlier = position.get(parent as string)
      if (earlier !== undefined && earlier > at) throw new Error(`bundle: line ${at + 1} names a record that travels after it — leaves before roots`)
    }
  }
  const sized = leafSizes(records)
  const seen = new Set<string>()
  const leaves = async function* (): AsyncIterable<Leaf> {
    for (;;) {
      const line = await reader.line(128)
      if (line === undefined) return
      const address = textOfBytes(line)
      if (!isCanonicalAddress(address)) throw new Error("bundle: a leaf is led by its address line")
      const size = sized.get(address)
      if (size === undefined) throw new Error(`bundle: leaf ${address} — no descriptor in the bundle names it`)
      if (seen.has(address)) throw new Error(`bundle: leaf ${address} twice`)
      seen.add(address)
      yield { leaf: address, size, bytes: reader.take(size) }
    }
  }
  return { records, leaves }
}

/** A bundle read whole, in memory — the shell roads and the tests:
 * the records and each present leaf's bytes by address. */
export const decodeBundle = async (
  bytes: Uint8Array,
  recordsCap = 1_000_000,
): Promise<Readonly<{ records: readonly Draft[]; leaves: Readonly<{ [leaf: string]: Uint8Array }> }>> => {
  const bundle = await openBundle(
    (async function* () {
      yield bytes
    })(),
    recordsCap,
  )
  const leaves: { [leaf: string]: Uint8Array } = {}
  for await (const leaf of bundle.leaves()) {
    const held: Uint8Array[] = []
    for await (const chunk of leaf.bytes) held.push(chunk)
    leaves[leaf.leaf as string] = concatBytes(held)
  }
  return { records: bundle.records, leaves }
}

/** A bundle RE-ROOTED for the relay: one record commits on top of the
 * record region — a machine's signature over the root it forwards — and
 * everything else passes through untouched, leaves streaming. */
export async function* withRoot(chunks: AsyncIterable<Uint8Array>, top: Draft, recordsCap = 1_000_000): AsyncIterable<Uint8Array> {
  const reader = new ByteReader(chunks)
  for (;;) {
    const line = await reader.line(recordsCap)
    if (line === undefined) throw new Error("bundle: no empty line ends the record region")
    if (line.length === 0) break
    yield line
    yield NEWLINE
  }
  yield encodeDraft(top)
  yield NEWLINE
  yield NEWLINE
  yield* reader.rest()
}
