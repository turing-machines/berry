import { readFileSync, writeFileSync } from "node:fs"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { seed } from "../composition/seed.ts"
import { importBundle } from "../memory/bundle.ts"
import { closure } from "../memory/graph.ts"

const [operation, input, command, flag, output] = process.argv.slice(2)

if (operation === "build" && input !== undefined && command !== undefined && flag === "--out" && output !== undefined) {
  const compiled = seed(readFileSync(input, "utf8"), readFileSync(command, "utf8"))
  writeFileSync(output, compiled.bundle)
  process.stdout.write(`${compiled.command}\n`)
} else if (operation === "inspect" && input !== undefined && command === undefined) {
  const memory = volatileMemory()
  const root = importBundle(memory, readFileSync(input))
  const blocks = closure(memory, root)
  process.stdout.write(`${JSON.stringify({ root: root.toString(), blocks: blocks.length, bytes: blocks.reduce((size, block) => size + block.bytes().length, 0) })}\n`)
} else {
  throw new Error("usage: node scripts/bundle.ts build <system.md> <command.md> --out <bundle> | inspect <bundle>")
}
