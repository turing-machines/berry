import { join } from "node:path"
import { MemoryTape } from "./adapters/memory-storage.ts"
import type { HeadId } from "./tape/block.ts"
import { Machine } from "./machine/machine.ts"
import { Port } from "./world/port.ts"
import { readCatalog } from "./model/catalog.ts"
import { assembleModel } from "./adapters/assemble.ts"
import { textOfParts } from "./adapters/chat-wire.ts"
import { loadDotEnv } from "./world/env.ts"
import type { Json } from "./tape/hash.ts"

/**
 * Live smoke: one real model, one head, one settled trace.
 *
 *   npx tsx berry/live.ts <catalog-model> "<prompt>"
 *
 * Keys come from the environment; a .env beside the repo root is read as a
 * fallback and never printed.
 */

const [, , modelName, ...promptParts] = process.argv
const prompt = promptParts.join(" ")
if (modelName === undefined || prompt === "") {
  console.error('usage: npx tsx berry/live.ts <catalog-model> "<prompt>"')
  process.exit(2)
}

loadDotEnv(join(import.meta.dirname, "..", ".env"))
const catalog = readCatalog(join(import.meta.dirname, "catalog", "models.yaml"))
const model = assembleModel(catalog, modelName)

const tape = new MemoryTape()
const machine = new Machine(tape, model)
const port = new Port(machine)
const main = "main" as HeadId

port.boot(main, prompt)
await machine.settle()

for (const hash of tape.scan()) {
  const block = machine.read(hash)
  if (block === undefined) continue
  const body = block.body
  const line =
    body.kind === "output"
      ? `output/${body.completion.stop}${body.completion.call === undefined ? "" : ` ${body.completion.call.tool}`}: ${textOfParts(body.completion.content as unknown as Json)}`
      : body.kind === "input"
        ? `input: ${textOfParts(body.content as unknown as Json)}`
        : body.kind === "result"
          ? `result: ${textOfParts(body.content as unknown as Json)}`
          : body.kind
  console.log(`[${block.head}] ${block.provenance} ${line}`)
}
const state = machine.headOf(main)
console.log(`-- ${state?.status}, queue ${state?.inputQueue.length ?? 0}, blocks ${[...tape.scan()].length}`)
