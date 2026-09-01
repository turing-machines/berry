import { Address } from "./address.ts"
import type { Block, Provenance } from "./block.ts"
import { arrangementOf, BlockDraft } from "./block.ts"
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
    const parts = Sequence.#parts(block.body.content)
    if (parts === undefined) throw new Error("sequence manifest is invalid")
    const values = parts.map((part): Address => {
      const held = part as { readonly kind: string; readonly block?: Address }
      if (held.kind !== "block" || held.block === undefined) throw new Error("sequence element must be a block part")
      return held.block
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
    Sequence.#parts(content)
  }

  static #parts(content: readonly unknown[]): readonly unknown[] | undefined {
    const declared = arrangementOf(content, "sequence")
    if (declared === undefined) return
    if (Object.keys(declared.manifest).length !== 1 || declared.manifest["sequence"] !== true) {
      throw new Error("sequence manifest must be exactly { sequence: true }")
    }
    for (const part of declared.parts) {
      if (!CanonicalCodec.isRecord(part) || part["kind"] !== "block") throw new Error("every sequence element must be a block part")
    }
    return declared.parts
  }

  static of(block: Block | undefined): Sequence | undefined {
    if (block?.body.kind !== "data") return undefined
    try {
      return Sequence.from(block)
    } catch {
      return undefined
    }
  }

  write(memory: Memory, provenance: Provenance = "world"): Address {
    return memory.append(BlockDraft.data([
      { kind: "json", value: { sequence: true } },
      ...this.values.map((block) => ({ kind: "block" as const, block })),
    ], provenance))
  }
}
