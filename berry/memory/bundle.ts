import { Address } from "./address.ts"
import { Blob } from "./blob.ts"
import { BlockCodec, BlockDraft } from "./block.ts"
import { sameBytes } from "./codec.ts"
import { RAW, SHA256_BYTES, SHA256_CODE, addressOf, digestOf, encodeFrame, readFrame } from "./frame.ts"
import type { Entry } from "./memory.ts"
import { Memory, MemoryFault } from "./memory.ts"
import { Closure, Graph } from "./graph.ts"

/** The one byte form of a graph closure: pragma, roots, then every entry as
 * a frame in canonical parent-before-child order — the same frame a record
 * segment rests in, so disk, wire and archive share one reader. */
const PRAGMA = new Uint8Array([0x42, 0x45, 0x52, 0x52, 0x59, 0x42, 0x4e, 0x44, 0x02])
const MULTIHASH_BYTES = 2 + SHA256_BYTES

export class Bundle {
  readonly closure: Closure

  constructor(closure: Closure) {
    if (closure.roots.length === 0) throw new Error("bundle requires a non-empty rooted closure")
    const byAddress = new Map(closure.entries.map((entry) => [entry.address.value, entry] as const))
    const seen = new Set<string>()
    const canonical: Address[] = []
    const visit = (address: Address): void => {
      if (seen.has(address.value)) return
      seen.add(address.value)
      const entry = byAddress.get(address.value)
      if (entry === undefined) throw new Error(`bundle closure misses ${address}`)
      if (!(entry instanceof Blob)) for (const parent of entry.parents) visit(parent)
      canonical.push(address)
    }
    for (const root of closure.roots) visit(root)
    if (!Address.same(canonical, closure.addresses)) {
      throw new Error("bundle closure is not in canonical parent-before-child order")
    }
    this.closure = closure
  }

  static export(memory: Memory, roots: readonly Address[]): Bundle {
    return new Bundle(new Graph(memory).closure(roots))
  }

  static decode(bytes: Uint8Array): Bundle {
    if (bytes.length < PRAGMA.length + 4 || !sameBytes(bytes.subarray(0, PRAGMA.length), PRAGMA)) throw new Error("not a Berry bundle")
    let at = PRAGMA.length
    const rootCount = new DataView(bytes.buffer, bytes.byteOffset + at, 4).getUint32(0)
    at += 4
    const roots: Address[] = []
    for (let held = 0; held < rootCount; held += 1) {
      if (at + MULTIHASH_BYTES > bytes.length) throw new Error("truncated bundle")
      if (bytes[at] !== SHA256_CODE || bytes[at + 1] !== SHA256_BYTES) throw new Error("bundle root names an unknown hash")
      roots.push(addressOf(bytes.subarray(at + 2, at + MULTIHASH_BYTES)))
      at += MULTIHASH_BYTES
    }
    const blocks = new BlockCodec()
    const entries: Entry[] = []
    while (at < bytes.length) {
      const read = readFrame(bytes, at)
      if (read === undefined) throw new Error("truncated bundle")
      const { frame } = read
      if (frame.encoding !== RAW) throw new Error("a bundle frame rests raw; it carries no dictionary")
      const address = Address.derive(frame.domain, frame.body)
      if (!address.equals(addressOf(frame.digest))) throw new Error(`bundle frame bytes do not hash to ${addressOf(frame.digest)}`)
      entries.push(frame.domain === "blob" ? new Blob(frame.body) : blocks.decode(address, frame.body))
      at = read.next
    }
    return new Bundle(new Closure(roots, entries))
  }

  encode(): Uint8Array {
    const blocks = new BlockCodec()
    const parts: Uint8Array[] = [PRAGMA]
    const count = new Uint8Array(4)
    new DataView(count.buffer).setUint32(0, this.closure.roots.length)
    parts.push(count)
    for (const root of this.closure.roots) parts.push(new Uint8Array([SHA256_CODE, SHA256_BYTES]), digestOf(root))
    for (const entry of this.closure.entries) {
      const body = entry instanceof Blob
        ? entry.bytes()
        : blocks.encode(new BlockDraft(entry.body, entry.provenance, entry.parents))
      parts.push(encodeFrame({ domain: entry instanceof Blob ? "blob" : "block", encoding: RAW, digest: digestOf(entry.address), body }))
    }
    const out = new Uint8Array(parts.reduce((size, part) => size + part.length, 0))
    let at = 0
    for (const part of parts) {
      out.set(part, at)
      at += part.length
    }
    return out
  }

  import(memory: Memory): readonly Address[] {
    for (const entry of this.closure.entries) {
      if (entry instanceof Blob) {
        const written = memory.appendBlob(entry.bytes())
        if (!written.equals(entry.address)) throw new MemoryFault("read_law", `bundle Blob changed address: ${entry.address}`)
      } else {
        const written = memory.append(new BlockDraft(entry.body, entry.provenance, entry.parents))
        if (!written.equals(entry.address)) throw new MemoryFault("read_law", `bundle Block changed address: ${entry.address}`)
      }
    }
    return this.closure.roots
  }
}
