import { readFileSync, writeFileSync } from "node:fs"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { compileSeed } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { importBundle } from "../memory/bundle.ts"
import { closure } from "../memory/graph.ts"

const [operation, input, root, flag, output] = process.argv.slice(2)

if (operation === "build" && input !== undefined && root !== undefined && flag === "--out" && output !== undefined) {
  const compiled = compileSeed(readSource(input), root)
  writeFileSync(output, compiled.bundle)
  process.stdout.write(`${JSON.stringify(Object.fromEntries([...compiled.descriptors].map(([name, address]) => [name, address.toString()])))}\n`)
} else if (operation === "inspect" && input !== undefined && root === undefined) {
  const memory = volatileMemory()
  const root = importBundle(memory, readFileSync(input))
  const blocks = closure(memory, root)
  process.stdout.write(`${JSON.stringify({ root: root.toString(), blocks: blocks.length, bytes: blocks.reduce((size, block) => size + block.bytes().length, 0) })}\n`)
} else {
  throw new Error("usage: node scripts/bundle.ts build <source-directory> <root-context-descriptor> --out <bundle> | inspect <bundle>")
}
