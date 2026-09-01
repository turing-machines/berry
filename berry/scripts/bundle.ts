import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { FileSystem } from "../adapters/file-system.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { seedBundle } from "../composition/seed.ts"
import { CommandLine } from "../infra/cli.ts"
import { Bundle } from "../memory/bundle.ts"
import { FileGraph, mediaTypeOf } from "../world/files.ts"

const run = (args: readonly string[]): void => {
  const line = new CommandLine(args)
  const operation = args[0]
  const source = args[1]
  const output = line.value("--out")
  if (operation === "fold" && source !== undefined && output !== undefined) {
    const bundle = seedBundle(new FileSystem({ root: resolve(source), mediaType: mediaTypeOf }))
    writeFileSync(resolve(output), bundle.encode())
    console.log(bundle.closure.roots[0]?.value)
    return
  }
  if (operation === "unfold" && source !== undefined && output !== undefined) {
    const memory = volatileMemory()
    const bundle = Bundle.decode(readFileSync(resolve(source)))
    const [root] = bundle.import(memory)
    if (root === undefined || bundle.closure.roots.length !== 1) throw new Error("filesystem bundle must have exactly one root")
    const files = new FileSystem({ root: resolve(output), mediaType: mediaTypeOf, create: true })
    files.write(".", new FileGraph(memory).write(root))
    return
  }
  if (operation === "inspect" && source !== undefined) {
    const bundle = Bundle.decode(readFileSync(resolve(source)))
    console.log(JSON.stringify({ roots: bundle.closure.roots.map((root) => root.value), entries: bundle.closure.entries.length }))
    return
  }
  line.fail("usage: node scripts/bundle.ts fold <directory> --out <bundle> | unfold <bundle> --out <directory> | inspect <bundle>")
}

run(process.argv.slice(2))
