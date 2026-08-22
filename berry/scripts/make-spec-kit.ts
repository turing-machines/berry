import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { MemoryTape } from "../adapters/memory-storage.ts"
import { ScriptedModel, say, trap } from "../adapters/scripted-model.ts"
import { Processor } from "../processor/processor.ts"
import { Port } from "../world/port.ts"
import { treeOf } from "../world/tree.ts"
import { compile } from "../processor/compile.ts"
import { readerOf } from "../tape/closure.ts"
import { foldChain } from "../processor/chain.ts"
import type { Registers } from "../processor/registers.ts"
import { writeRegister } from "../processor/registers.ts"
import { canonicalText, addressOf, textOfBytes } from "../tape/hash.ts"
import type { Hash, Json } from "../tape/hash.ts"
import { draftOf, encodeDraft } from "../tape/block.ts"

/**
 * The conformance kit's builder: one deterministic tape exercising every
 * frozen surface of the contract — records of every kind, a settled
 * trap/result pair, a pending input, a tree, a blob-store descriptor, an
 * unknown kind and one junk line (both inert) — plus the derived facts a
 * conforming implementation must reproduce byte-for-byte: the chain's
 * fold and two compiled contexts. Everything is content-addressed and
 * scripted, so the kit regenerates identically forever; a test pins
 * the checked-in files to this builder.
 */

export type Kit = Readonly<{ tapeLog: string; chain: string; compiles: string }>

export const buildKit = async (): Promise<Kit> => {
  const tape = new MemoryTape()
  const model = new ScriptedModel([trap("load", { name: "system" }), say("the reply")])
  const processor = new Processor(tape, model)
  const port = new Port(processor)

  const system = port.put("the standing declaration")
  writeRegister(processor.state().registers, { name: "system", block: system })
  const grove = treeOf({ "a.md": "alpha", "b.md": "beta" })
  port.commit(grove.drafts)
  port.deliver("hello machine")
  await processor.drain()
  port.deliver("queued words") // stays pending: the queue is part of the kit
  // a blob-store descriptor, an unknown kind and junk bytes: inert to the fold
  const blob = addressOf(new TextEncoder().encode("payload bytes"))
  port.commit([draftOf({ kind: "bytes", blob, mediaType: "text/plain", size: 13 }, "world")])
  tape.append(encodeDraft(draftOf({ kind: "hologram", shimmer: true } as never, "world")))
  tape.append(new TextEncoder().encode("not a record at all"))

  const read = readerOf(tape)
  const chain = foldChain(() => tape.scan(), read)
  const tapeLog = [...tape.scan()].map((hash) => textOfBytes(tape.read(hash))).join("\n") + "\n"

  // the visibility cursor for the second compile: the trap output
  let cut: Hash | undefined
  for (const hash of tape.scan()) {
    const block = read(hash)
    if (block?.body.kind === "output" && block.body.completion.stop === "trap") cut = block.id
  }

  const scenarios: readonly { written: Json; registers: Registers }[] = [
    {
      written: { system: system as string, bindings: { notes: grove.root as string } },
      registers: { system, bindings: new Map([["notes", grove.root]]) },
    },
    {
      written: { system: system as string, base: cut as string, tools: ["bind", "load"], bindings: {} },
      registers: { system, base: cut as Hash, tools: ["bind", "load"], bindings: new Map() },
    },
  ]
  const compiles = scenarios.map(({ written, registers }) => ({
    registers: written,
    context: compile(read, chain, registers) as unknown as Json,
  }))

  return {
    tapeLog,
    chain: canonicalText(chain as unknown as Json) + "\n",
    compiles: canonicalText(compiles as unknown as Json) + "\n",
  }
}

if (process.argv[1] !== undefined && import.meta.url.endsWith(process.argv[1].split("/").pop() as string)) {
  const dir = join(import.meta.dirname, "..", "spec", "kit")
  mkdirSync(dir, { recursive: true })
  const kit = await buildKit()
  writeFileSync(join(dir, "tape.log"), kit.tapeLog, "utf8")
  writeFileSync(join(dir, "chain.json"), kit.chain, "utf8")
  writeFileSync(join(dir, "compiles.json"), kit.compiles, "utf8")
  console.log(`spec kit written to ${dir}`)
}
