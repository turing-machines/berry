import { readFileSync, writeFileSync } from "node:fs"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { compileSeed, seedOffer } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { importBundle } from "../memory/bundle.ts"
import { closure } from "../memory/graph.ts"

const [operation, input, root, flag, output] = process.argv.slice(2)

if (operation === "build" && input !== undefined && root !== undefined && flag === "--out" && output !== undefined) {
  writeFileSync(output, ((source) => compileSeed(source, root, seedOffer(source)))(readSource(input)))
} else if (operation === "inspect" && input !== undefined && root === undefined) {
  const memory = volatileMemory()
  const root = importBundle(memory, readFileSync(input))
  const blocks = closure(memory, root)
  process.stdout.write(`${JSON.stringify({ root: root.toString(), blocks: blocks.length, bytes: blocks.reduce((size, block) => size + block.bytes().length, 0) })}\n`)
} else {
  throw new Error("usage: node scripts/bundle.ts build <source-directory> <root-context-descriptor> --out <bundle> | inspect <bundle>")
}
