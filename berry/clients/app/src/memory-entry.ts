import type { WireBlock, WireContent, WireMemoryEntry } from "../../../server/wire.ts"
import { isCanonicalAddress } from "./route.ts"

export type AddressResolution = Readonly<{ address?: string; fault?: "address_invalid" | "address_unknown" | "address_ambiguous" }>
export type MemoryEdge = Readonly<{ role: string; address: string }>

/** The verified client view of exactly one immutable memory entry. */
export class MemorySelection {
  readonly entry: WireMemoryEntry
  readonly address: string

  constructor(address: string, entry: WireMemoryEntry) {
    if (!isCanonicalAddress(address)) throw new Error("memory_address_invalid")
    const returned = entry.kind === "block" ? entry.block.id : entry.address
    if (returned !== address) throw new Error("memory_address_mismatch")
    if (!Number.isSafeInteger(entry.size) || entry.size < 0) throw new Error("memory_size_invalid")
    if (entry.kind === "block") {
      for (const parent of entry.block.parents) if (!isCanonicalAddress(parent)) throw new Error("memory_parent_invalid")
    }
    this.entry = entry
    this.address = address
    Object.freeze(this)
  }

  get block(): WireBlock | undefined {
    return this.entry.kind === "block" ? this.entry.block : undefined
  }

  resolve(operand: string, visible: readonly string[]): AddressResolution {
    const word = operand.trim().toLowerCase()
    if (isCanonicalAddress(word)) return { address: word }
    const digest = word.replace(/^#/, "").replace(/^sha256:/, "")
    if (!/^[0-9a-f]{8,64}$/.test(digest)) return { fault: "address_invalid" }
    if (digest.length === 64) return { address: `sha256:${digest}` }
    const found = [...new Set(visible)].filter((address) => address.slice(7).startsWith(digest))
    if (found.length === 0) return { fault: "address_unknown" }
    if (found.length > 1) return { fault: "address_ambiguous" }
    const target = found[0]
    return target === undefined ? { fault: "address_unknown" } : { address: target }
  }

  static content(block: WireBlock): WireContent {
    if (block.body.kind === "bytes") return []
    if (block.body.kind === "output") return block.body.completion.content
    return block.body.content
  }

  static edges(block: WireBlock): readonly MemoryEdge[] {
    const edges: MemoryEdge[] = []
    const add = (role: string, address: string): void => {
      if (!edges.some((edge) => edge.role === role && edge.address === address)) edges.push({ role, address })
    }
    const content = (held: WireContent): void => {
      for (const part of held) if (part.kind === "block") add("content", part.block)
    }
    switch (block.body.kind) {
      case "input":
        add("tag", block.body.tag)
        content(block.body.content)
        break
      case "data":
        content(block.body.content)
        break
      case "output":
        add("tag", block.body.tag)
        add("base", block.body.base)
        if (block.body.frame !== undefined) add("frame", block.body.frame)
        content(block.body.completion.content)
        break
      case "result":
        add("call", block.body.call)
        add("tag", block.body.tag)
        content(block.body.content)
        break
      case "bytes":
        for (const chunk of block.body.chunks) add("chunk", chunk.leaf)
        break
    }
    return edges
  }
}
