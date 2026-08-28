import { Address } from "./address.ts"
import type { Block, Provenance } from "./block.ts"
import { BlockDraft } from "./block.ts"
import { CanonicalCodec } from "./codec.ts"
import type { Memory } from "./memory.ts"

/** A canonical finite function from positions to typed Block values (§5). */
export class Sequence {
  readonly values: readonly Address[]

  constructor(values: Iterable<Address> = []) {
    this.values = Object.freeze([...values])
    Object.freeze(this)
  }

  static from(block: Block): Sequence {
    if (block.body.kind !== "data") throw new Error("sequence must be a data block")
    Sequence.assertDeclaration(block.body.content)
    const manifest = block.body.content[0]
    if (manifest?.kind !== "json" || !CanonicalCodec.isRecord(manifest.value) || !Object.hasOwn(manifest.value, "sequence")) {
      throw new Error("sequence manifest is invalid")
    }
    const values = block.body.content.slice(1).map((part): Address => {
      if (part.kind !== "block") throw new Error("sequence element must be a block part")
      return part.block
    })
    // An arrangement's parents are exactly its derived references — the law
    // BlockDraft owns; a decoded Sequence cannot smuggle extra lead edges.
    if (!Address.same(new BlockDraft(block.body, block.provenance).parents, block.parents)) {
      throw new Error("sequence parents differ from its values")
    }
    return new Sequence(values)
  }

  /** A `sequence` key declares the arrangement. Content without it remains
   * ordinary data; a malformed declaration never silently changes kind. */
  static assertDeclaration(content: readonly unknown[]): void {
    const at = content.findIndex((part) => CanonicalCodec.isRecord(part) && part["kind"] === "json" && CanonicalCodec.isRecord(part["value"]) && Object.hasOwn(part["value"], "sequence"))
    if (at < 0) return
    if (at !== 0) throw new Error("sequence manifest must be the first content part")
    const [manifest, ...parts] = content
    if (!CanonicalCodec.isRecord(manifest) || manifest["kind"] !== "json" || !CanonicalCodec.isRecord(manifest["value"]) || Object.keys(manifest["value"]).length !== 1 || manifest["value"]["sequence"] !== true) {
      throw new Error("sequence manifest must be exactly { sequence: true }")
    }
    for (const part of parts) {
      if (!CanonicalCodec.isRecord(part) || part["kind"] !== "block") throw new Error("every sequence element must be a block part")
    }
  }

  static of(block: Block | undefined): Sequence | undefined {
    if (block?.body.kind !== "data") return undefined
    const manifest = block.body.content[0]
    if (manifest?.kind !== "json" || !CanonicalCodec.isRecord(manifest.value) || manifest.value["sequence"] === undefined) return undefined
    try {
      return Sequence.from(block)
    } catch {
      return undefined
    }
  }

  get length(): number {
    return this.values.length
  }

  get(at: number): Address | undefined {
    return Number.isSafeInteger(at) && at >= 0 ? this.values[at] : undefined
  }

  draft(provenance: Provenance = "world"): BlockDraft {
    return BlockDraft.data([
      { kind: "json", value: { sequence: true } },
      ...this.values.map((block) => ({ kind: "block" as const, block })),
    ], provenance)
  }

  write(memory: Memory, provenance: Provenance = "world"): Address {
    return memory.append(this.draft(provenance))
  }
}
