import { readFileSync, readdirSync } from "node:fs"
import { join, relative, resolve, sep } from "node:path"
import type { Address } from "../memory/address.ts"
import { BlockDraft } from "../memory/block.ts"
import { Bundle } from "../memory/bundle.ts"
import { Memory } from "../memory/memory.ts"

/** Composition turns the seed source into the Bundle supplied to Machine.start. */
export class Image {
  static fromDirectory(path: string): Bundle {
    const source = resolve(path)
    const memory = Memory.volatile()
    const entries: Record<string, string> = {}
    const references: Address[] = []
    for (const file of Image.files(source)) {
      const name = relative(source, file).split(sep).join("/")
      const address = memory.append(BlockDraft.data([{ kind: "text", text: readFileSync(file, "utf8") }], "world"))
      entries[name] = address.value
      references.push(address)
    }
    const root = memory.append(BlockDraft.data([
      { kind: "json", value: { image: entries } },
      ...references.map((block) => ({ kind: "block" as const, block })),
    ], "world"))
    return Bundle.capture(memory, [root])
  }

  private static *files(path: string): Iterable<string> {
    for (const entry of readdirSync(path, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
      const child = join(path, entry.name)
      if (entry.isDirectory()) yield* Image.files(child)
      else if (entry.isFile()) yield child
      else throw new Error(`unsupported image entry ${child}`)
    }
  }
}
