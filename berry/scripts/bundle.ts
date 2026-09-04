import { readFileSync, writeFileSync } from "node:fs"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { seed } from "../composition/seed.ts"
import { readSeedSource } from "../composition/source.ts"
import { importBundle } from "../memory/bundle.ts"
import { closure } from "../memory/graph.ts"

const [operation, input, flag, output] = process.argv.slice(2)

if (operation === "build" && input !== undefined && flag === "--out" && output !== undefined) {
  const compiled = seed(readSeedSource(input))
  writeFileSync(output, compiled.bundle)
  process.stdout.write(`${JSON.stringify(Object.fromEntries([...compiled.programs].map(([name, address]) => [name, address.toString()])))}\n`)
} else if (operation === "inspect" && input !== undefined && flag === undefined) {
  const memory = volatileMemory()
  const root = importBundle(memory, readFileSync(input))
  const blocks = closure(memory, root)
  process.stdout.write(`${JSON.stringify({ root: root.toString(), blocks: blocks.length, bytes: blocks.reduce((size, block) => size + block.bytes().length, 0) })}\n`)
} else {
  throw new Error("usage: node scripts/bundle.ts build <seed-directory> --out <bundle> | inspect <bundle>")
}
