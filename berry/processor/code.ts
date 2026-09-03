import { Address } from "../memory/address.ts"
import type { Block } from "../memory/block.ts"

const MAGIC = new Uint8Array([0x42, 0x52, 0x59, 0x01])
const HEADER = MAGIC.length + 4
const TEXT = 0
const REFERENCE = 1

export type CodePart =
  | Readonly<{ kind: "text"; bytes: Uint8Array }>
  | Readonly<{ kind: "reference"; address: Address }>

const same = (left: Uint8Array, right: Uint8Array): boolean => left.length === right.length && left.every((byte, at) => byte === right[at])

const natural = (value: number, name: string): number => {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffffffff) throw new Error(`${name} exceeds u32`)
  return value
}

/** Model-neutral processor code. References select members of the Block edge set. */
export const encodeCode = (parts: readonly CodePart[], edges: readonly Address[]): Uint8Array => {
  const canonical = [...new Map(edges.map((edge) => [edge.toString(), edge])).values()].sort(Address.compare)
  if (!Address.same(edges, canonical)) throw new Error("code edges are not a canonical set")
  const index = new Map(edges.map((edge, at) => [edge.toString(), at]))
  const sizes = parts.map((part) => part.kind === "text" ? 1 + 4 + part.bytes.length : 1 + 4)
  const out = new Uint8Array(HEADER + sizes.reduce((sum, size) => sum + size, 0))
  out.set(MAGIC)
  const view = new DataView(out.buffer)
  view.setUint32(MAGIC.length, natural(parts.length, "code part count"))
  let cursor = HEADER
  for (const part of parts) {
    if (part.kind === "text") {
      if (part.bytes.length === 0) throw new Error("code has an empty text part")
      out[cursor] = TEXT
      view.setUint32(cursor + 1, natural(part.bytes.length, "code text length"))
      out.set(part.bytes, cursor + 5)
      cursor += 5 + part.bytes.length
      continue
    }
    const at = index.get(part.address.toString())
    if (at === undefined) throw new Error(`code reference is not a Block edge: ${part.address}`)
    out[cursor] = REFERENCE
    view.setUint32(cursor + 1, at)
    cursor += 5
  }
  return out
}

export const decodeCode = (block: Block): readonly CodePart[] => {
  const bytes = block.data()
  if (bytes.length < HEADER || !same(bytes.subarray(0, MAGIC.length), MAGIC)) throw new Error(`${block.address} is not executable code`)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const count = view.getUint32(MAGIC.length)
  const parts: CodePart[] = []
  const used = new Set<number>()
  let cursor = HEADER
  for (let at = 0; at < count; at += 1) {
    const kind = bytes[cursor]
    if (kind === undefined || cursor + 5 > bytes.length) throw new Error("code is truncated")
    const value = view.getUint32(cursor + 1)
    cursor += 5
    if (kind === TEXT) {
      if (value === 0 || cursor + value > bytes.length) throw new Error("code text is malformed")
      const text = bytes.slice(cursor, cursor + value)
      if (parts.at(-1)?.kind === "text") throw new Error("adjacent text parts are not canonical")
      parts.push({ kind: "text", bytes: text })
      cursor += value
      continue
    }
    if (kind !== REFERENCE) throw new Error("code contains an unknown part")
    const address = block.edges[value]
    if (address === undefined) throw new Error("code references an absent edge")
    used.add(value)
    parts.push({ kind: "reference", address })
  }
  if (cursor !== bytes.length) throw new Error("code has trailing bytes")
  if (used.size !== block.edges.length) throw new Error("code has unused edges")
  return Object.freeze(parts)
}

export const renderCode = (block: Block): string => {
  const decoder = new TextDecoder("utf-8", { fatal: true })
  return decodeCode(block).map((part) => part.kind === "text" ? decoder.decode(part.bytes) : part.address.toString()).join("")
}
