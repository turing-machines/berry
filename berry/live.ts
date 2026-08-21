import { join } from "node:path"
import { MemoryTape } from "./adapters/memory-storage.ts"
import { Processor } from "./processor/processor.ts"
import { loopOf } from "./processor/loop.ts"
import { Port } from "./world/port.ts"
import { readCatalog } from "./model/catalog.ts"
import { assembleModel } from "./adapters/assemble.ts"
import { textOfParts } from "./adapters/chat-wire.ts"
import { loadDotEnv } from "./infra/env.ts"
import { hostClock } from "./adapters/host-clock.ts"
import type { Json } from "./tape/hash.ts"

/**
 * Live smoke: one real model, one settled trace.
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
const processor = new Processor(tape, model)
const port = new Port(processor, hostClock)

port.deliver(prompt)
await loopOf(processor).drain()

for (const hash of tape.scan()) {
  const block = processor.read(hash)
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
  console.log(`${block.provenance} ${line}`)
}
const state = processor.state()
console.log(`-- ${state.chain.status}, queue ${state.chain.inputQueue.length}, blocks ${[...tape.scan()].length}`)
