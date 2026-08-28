import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { FileSystem } from "../adapters/file-system.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { CommandLine } from "../infra/cli.ts"
import { Bundle } from "../memory/bundle.ts"
import { FileGraph, mediaTypeOf } from "../world/files.ts"

class BundleCommand {
  readonly #args: readonly string[]
  readonly #line: CommandLine
  constructor(args: readonly string[]) {
    this.#args = args
    this.#line = new CommandLine(args)
  }

  async run(): Promise<void> {
    const operation = this.#args[0]
    const source = this.#args[1]
    const output = this.#line.value("--out")
    if (operation === "fold" && source !== undefined && output !== undefined) {
      const memory = volatileMemory()
      const files = new FileSystem({ root: resolve(source), mediaType: mediaTypeOf })
      const root = new FileGraph(memory).read(files.read("."), "world")
      writeFileSync(resolve(output), Bundle.export(memory, [root]).encode())
      console.log(root.value)
      return
    }
    if (operation === "unfold" && source !== undefined && output !== undefined) {
      const memory = volatileMemory()
      const bundle = Bundle.decode(new Uint8Array(readFileSync(resolve(source))))
      const [root] = bundle.import(memory)
      if (root === undefined || bundle.closure.roots.length !== 1) throw new Error("filesystem bundle must have exactly one root")
      const files = new FileSystem({ root: resolve(output), mediaType: mediaTypeOf, create: true })
      files.write(".", new FileGraph(memory).write(root))
      return
    }
    if (operation === "inspect" && source !== undefined) {
      const bundle = Bundle.decode(new Uint8Array(readFileSync(resolve(source))))
      console.log(JSON.stringify({ roots: bundle.closure.roots.map((root) => root.value), entries: bundle.closure.entries.length }))
      return
    }
    this.#line.fail("usage: node scripts/bundle.ts fold <directory> --out <bundle> | unfold <bundle> --out <directory> | inspect <bundle>")
  }
}

await new BundleCommand(process.argv.slice(2)).run()
