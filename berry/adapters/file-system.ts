import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { extname, join, resolve, sep } from "node:path"
import type { Address } from "../memory/address.ts"
import { BlockDraft } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import { Payload } from "../memory/payload.ts"
import { Tree } from "../memory/tree.ts"

const compare = (left: string, right: string): number => left < right ? -1 : left > right ? 1 : 0
const utf8 = new TextDecoder("utf-8", { fatal: true })

/** The filesystem boundary: host paths become Trees and Trees become paths. */
export class FileSystem {
  capture(path: string, memory: Memory): Address {
    return this.#capture(resolve(path), memory)
  }

  materialize(root: Address, memory: Memory, path: string): void {
    const target = resolve(path)
    mkdirSync(target, { recursive: true })
    this.#materialize(root, memory, target)
  }

  #capture(path: string, memory: Memory): Address {
    const entries: Array<{ label: string; address: Address }> = []
    for (const entry of readdirSync(path, { withFileTypes: true }).sort((left, right) => compare(left.name, right.name))) {
      const child = join(path, entry.name)
      let address: Address
      if (entry.isDirectory()) {
        address = this.#capture(child, memory)
      } else if (entry.isFile()) {
        const bytes = new Uint8Array(readFileSync(child))
        address = extname(entry.name).toLowerCase() === ".md"
          ? memory.append(BlockDraft.data([{ kind: "text", text: utf8.decode(bytes) }], "world"))
          : Payload.fromBytes(memory, bytes, "application/octet-stream", "world").descriptor
      } else {
        throw new Error(`unsupported filesystem entry ${child}`)
      }
      entries.push({ label: entry.name, address })
    }
    return new Tree(entries).write(memory)
  }

  #materialize(root: Address, memory: Memory, target: string): void {
    const tree = Tree.from(this.#record(root, memory))
    for (const entry of tree.entries) {
      this.#segment(entry.label)
      const output = resolve(target, entry.label)
      if (!output.startsWith(`${target}${sep}`)) throw new Error(`filesystem label escapes its root: ${entry.label}`)
      const block = memory.read(entry.address)
      const child = Tree.of(block)
      if (child !== undefined) {
        mkdirSync(output, { recursive: true })
        this.#materialize(entry.address, memory, output)
        continue
      }
      let bytes: Uint8Array
      if (block?.body.kind === "data" && block.body.content.every((part) => part.kind === "text")) {
        bytes = new TextEncoder().encode(block.body.content.map((part) => part.kind === "text" ? part.text : "").join(""))
      } else if (block?.body.kind === "bytes") {
        bytes = Payload.open(memory, entry.address).bytes()
      } else {
        throw new Error(`tree entry ${entry.label} cannot be represented as a file`)
      }
      writeFileSync(output, bytes)
    }
  }

  #record(address: Address, memory: Memory) {
    const block = memory.read(address)
    if (block === undefined) throw new Error(`filesystem tree does not stand: ${address}`)
    return block
  }

  #segment(label: string): void {
    if (label === "." || label === ".." || label.includes("/") || label.includes("\\") || label.includes("\0")) {
      throw new Error(`tree label is not one filesystem segment: ${label}`)
    }
  }
}
