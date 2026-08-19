import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { buildKit } from "../scripts/make-spec-kit.ts"
import { FileTape } from "../adapters/file-storage.ts"
import { foldChain, readerOf } from "../processor/fold.ts"
import { compile } from "../processor/compile.ts"
import type { Registers } from "../processor/registers.ts"
import { canonicalText, isJsonRecord } from "../tape/hash.ts"
import type { Hash, Json } from "../tape/hash.ts"

/**
 * The contract's kit (spec/CONTRACT.md): the published files ARE the
 * machine — regeneration matches them byte for byte, and this
 * implementation checks against the files alone, the same road a foreign
 * implementation walks (`python3 spec/berry.py check spec/kit` is the
 * second one).
 */

const KIT = join(import.meta.dirname, "..", "spec", "kit")

test("the published kit IS the machine — regeneration matches the checked-in bytes exactly", async () => {
  const kit = await buildKit()
  assert.equal(kit.tapeLog, readFileSync(join(KIT, "tape.log"), "utf8"))
  assert.equal(kit.chain, readFileSync(join(KIT, "chain.json"), "utf8"))
  assert.equal(kit.compiles, readFileSync(join(KIT, "compiles.json"), "utf8"))
})

test("this implementation passes its own published kit — fold and compile from the files alone", () => {
  const tape = new FileTape(KIT)
  const read = readerOf(tape)
  const chain = foldChain(tape, read)
  assert.equal(canonicalText(chain as unknown as Json), readFileSync(join(KIT, "chain.json"), "utf8").trimEnd())
  const published = JSON.parse(readFileSync(join(KIT, "compiles.json"), "utf8")) as readonly Json[]
  for (const held of published) {
    assert.ok(isJsonRecord(held))
    const spelled = held["registers"]
    assert.ok(isJsonRecord(spelled))
    const bindings = isJsonRecord(spelled["bindings"]) ? spelled["bindings"] : {}
    const registers: Registers = {
      ...(typeof spelled["system"] === "string" ? { system: spelled["system"] as Hash } : {}),
      ...(typeof spelled["after"] === "string" ? { after: spelled["after"] as Hash } : {}),
      ...(Array.isArray(spelled["tools"]) ? { tools: spelled["tools"] as string[] } : {}),
      bindings: new Map(Object.entries(bindings).map(([name, pin]) => [name, pin as Hash])),
    }
    const context = compile(read, { chain, registers })
    assert.equal(canonicalText(context as unknown as Json), canonicalText(held["context"] as Json))
  }
})
