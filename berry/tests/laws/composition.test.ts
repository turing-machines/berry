import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { isFault } from "../../core/fault.ts"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { bindingKeyFrom, headNameFrom, toolNameFrom } from "../../core/names.ts"
import { decodeMessage } from "../../core/message.ts"
import { foldBindingView } from "../../core/binding-view.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { Head } from "../../machine/head.ts"
import type { Model, ModelConfig, ModelContext, ModelEvent } from "../../ports/model.ts"
import { Step } from "../../machine/step.ts"
import { SystoolTable } from "../../machine/systool-table.ts"
import { SYSTOOL_HANDLERS } from "../../machine/systools.ts"
import { loadSeedImage } from "../../composition/seed.ts"
import { boot } from "../../composition/boot.ts"

const main = headNameFrom("main")

const writeSeed = async (dir: string, instruction: string, echoMain: string): Promise<void> => {
  await mkdir(join(dir, "instructions"), { recursive: true })
  await mkdir(join(dir, "tools", "echo"), { recursive: true })
  await writeFile(join(dir, "identity.md"), "I am the seeded machine.")
  await writeFile(join(dir, "instructions", "style.md"), instruction)
  await writeFile(join(dir, "tools", "echo", "schema.json"), JSON.stringify({ description: "echo a word" }))
  await writeFile(join(dir, "tools", "echo", "main"), echoMain)
}

const rig = async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-seed-"))
  await writeSeed(dir, "Answer tersely.", "You echo the given word back.")
  const records = new MemoryRecords(new MemoryBlobs())
  const view = async () => {
    const at = await records.snapshot()
    const state = await records.getHead(at, main)
    assert.ok(state !== undefined)
    return { at, state, bindings: foldBindingView((id) => at.block(id), state.tip) }
  }
  return { dir, records, view, cleanup: () => rm(dir, { recursive: true, force: true }) }
}

test("§19.1/§19.5 an empty store boots one root Head from identity.md, with instructions and tools bound", async () => {
  const { dir, records, view, cleanup } = await rig()
  try {
    await boot(records, await loadSeedImage(dir))
    const { at, state, bindings } = await view()
    assert.equal(state.status, "open")
    let cursor: BlockId | undefined = state.tip
    let root: Block | undefined
    while (cursor !== undefined) {
      root = at.block(cursor)
      assert.ok(root !== undefined)
      cursor = root.parents[0]
    }
    const identity = decodeMessage(root!.payload)
    assert.ok(identity.role === "system" && identity.parts[0]?.kind === "text" && identity.parts[0].text === "I am the seeded machine.")
    const instruction = bindings.get(bindingKeyFrom("prefix/instructions/style.md"))
    assert.ok(instruction?.address !== undefined && "block" in instruction.address)
    const echo = bindings.get(bindingKeyFrom("tools/echo"))
    assert.deepEqual(echo?.value, { description: "echo a word" })
  } finally {
    await cleanup()
  }
})

test("§19.1 imported blocks alone never suppress boot; reopening never replays it", async () => {
  const { dir, records, view, cleanup } = await rig()
  try {
    const stray = Block.create({
      type: MESSAGE_TYPE,
      payload: { role: "user", parts: [{ kind: "text", text: "imported" }] },
      provenance: { kind: "adapter", data: null },
      parents: [],
    })
    await records.commit({ blocks: [stray], applyRefs: [], headChanges: [] })
    const seed = await loadSeedImage(dir)
    await boot(records, seed)
    const first = await view()
    await boot(records, seed)
    const second = await view()
    assert.equal(second.state.tip, first.state.tip)
    assert.equal(second.state.epoch, first.state.epoch)
  } finally {
    await cleanup()
  }
})

test("§19.2 boot binds through ordinary machine-authored sys_bind pairs — no privileged format", async () => {
  const { dir, records, view, cleanup } = await rig()
  try {
    await boot(records, await loadSeedImage(dir))
    const { at, bindings } = await view()
    const echo = bindings.get(bindingKeyFrom("tools/echo"))
    assert.ok(echo !== undefined)
    const result = at.block(echo.result)
    assert.ok(result !== undefined)
    const message = decodeMessage(result.payload)
    assert.ok(message.role === "tool_result")
    const call = at.block(message.call)
    assert.equal(call?.provenance.kind, "machine")
  } finally {
    await cleanup()
  }
})

test("§19.4 reopening adds the missing and replaces the machine-owned", async () => {
  const { dir, records, view, cleanup } = await rig()
  try {
    await boot(records, await loadSeedImage(dir))
    const before = await view()
    await writeSeed(dir, "Answer at length, with care.", "You echo the given word back.")
    await mkdir(join(dir, "tools", "shout"), { recursive: true })
    await writeFile(join(dir, "tools", "shout", "schema.json"), JSON.stringify({ description: "shout a word" }))
    await writeFile(join(dir, "tools", "shout", "main"), "You shout the given word.")
    await boot(records, await loadSeedImage(dir))
    const after = await view()
    assert.ok(after.bindings.get(bindingKeyFrom("tools/shout")) !== undefined) // added
    const instructionBefore = before.bindings.get(bindingKeyFrom("prefix/instructions/style.md"))
    const instructionAfter = after.bindings.get(bindingKeyFrom("prefix/instructions/style.md"))
    assert.ok(instructionBefore?.address !== undefined && instructionAfter?.address !== undefined)
    assert.notDeepEqual(instructionAfter.address, instructionBefore.address) // replaced at new content
    const echoBefore = before.bindings.get(bindingKeyFrom("tools/echo"))
    const echoAfter = after.bindings.get(bindingKeyFrom("tools/echo"))
    assert.deepEqual(echoAfter?.address, echoBefore?.address) // unchanged content stays untouched
  } finally {
    await cleanup()
  }
})

test("§19.4 a Model-authored change or clear relinquishes ownership and is never silently reinstalled", async () => {
  const { dir, records, view, cleanup } = await rig()
  try {
    const seed = await loadSeedImage(dir)
    await boot(records, seed)
    const { at, state } = await view()
    const own = Block.create({
      type: MESSAGE_TYPE,
      payload: { role: "system", parts: [{ kind: "text", text: "my own echo now" }] },
      provenance: { kind: "model", data: null },
      parents: [],
    })
    const call = Block.create({
      type: MESSAGE_TYPE,
      payload: { role: "tool_call", tool: "sys_bind", input: { key: "tools/echo" }, targets: { address: own.id } },
      provenance: { kind: "model", data: null },
      parents: [state.tip, own.id],
    })
    const result = Block.create({
      type: MESSAGE_TYPE,
      payload: {
        role: "tool_result",
        call: call.id,
        status: "ok",
        binding: { key: "tools/echo", value: { description: "mine" }, address: { block: own.id } },
      },
      provenance: { kind: "machine", data: { op: "result" } },
      parents: [call.id, own.id],
    })
    await records.commit({ blocks: [own, call, result], applyRefs: [], headChanges: [new Head(state).advance(result.id, 0)] })
    await boot(records, seed)
    const after = await view()
    const echo = after.bindings.get(bindingKeyFrom("tools/echo"))
    assert.deepEqual(echo?.value, { description: "mine" }) // the Model's change stands
    assert.deepEqual(echo?.address, { block: own.id })
  } finally {
    await cleanup()
  }
})


test("§19.5 the seed door and the binding door cannot drift: a defective descriptor refuses at boot, a readable one stores canonically", async () => {
  const { dir, records, view, cleanup } = await rig()
  try {
    // a descriptor whose schema no reading disambiguates refuses at boot
    // with the write door's own fault — never a booted invisible tool
    await writeFile(
      join(dir, "tools", "echo", "schema.json"),
      JSON.stringify({ description: "echo", input: { type: "object", required: 7 } }),
    )
    await assert.rejects(
      async () => boot(records, await loadSeedImage(dir)),
      (e: unknown) => isFault(e) && e.fault.code === "tool_schema_invalid",
    )
    // a descriptor the readings canonicalize stores the canonical form —
    // the same §17 Priors coercions the live write door applies
    await writeFile(
      join(dir, "tools", "echo", "schema.json"),
      JSON.stringify({ name: "echo", description: "echo", input: { type: "object", additionalProperties: "false" } }),
    )
    await boot(records, await loadSeedImage(dir))
    const { bindings } = await view()
    const bound = bindings.get(bindingKeyFrom("tools/echo"))
    assert.ok(bound !== undefined && isJsonObject(bound.value))
    assert.equal(bound.value["name"], undefined) // the equal name dropped — no second copy
    const input = bound.value["input"]
    assert.ok(isJsonObject(input))
    assert.equal(input["additionalProperties"], false) // the stringly boolean stored canonical
  } finally {
    await cleanup()
  }
})

test("§19.2/§9.8 genesis establishes the Window boundary: boot plumbing never enters composed messages — the seed speaks through Prefix and the table", async () => {
  const { dir, records, cleanup } = await rig()
  try {
    await boot(records, await loadSeedImage(dir))
    class SeeingModel implements Model {
      readonly contexts: ModelContext[] = []

      generate(_config: ModelConfig, context: ModelContext): AsyncIterable<ModelEvent> {
        this.contexts.push(context)
        return (async function* () {
          yield { kind: "text", delta: "hello" } as ModelEvent
          yield { kind: "end", carry: null } as ModelEvent
        })()
      }
    }
    const model = new SeeingModel()
    const step = new Step({
      records,
      blobs: new MemoryBlobs(),
      model,
      config: { model: { provider: "fake", model: "fake-1" } },
      table: SystoolTable.build(new Set()),
      handlers: SYSTOOL_HANDLERS,
    })
    const state = await records.getHead(await records.snapshot(), main)
    assert.ok(state !== undefined)
    const input = Block.create({
      type: MESSAGE_TYPE,
      payload: { role: "user", parts: [{ kind: "text", text: "first question" }] },
      provenance: { kind: "adapter", data: { via: "test" } },
      parents: [],
    })
    await records.commit({ blocks: [input], applyRefs: [], headChanges: [new Head(state).enqueue([input.id])] })
    assert.equal((await step.run(main)).kind, "settled")
    const context = model.contexts[0]
    assert.ok(context !== undefined)
    assert.equal(context.window.length, 1) // only the landing — no seed bind pair replays as a message
    assert.ok(!JSON.stringify(context.window).includes("sys_bind"))
    const system = JSON.stringify(context.system)
    assert.ok(system.includes("I am the seeded machine.")) // identity stands as prefix/identity (§19.5)
    assert.ok(system.includes("Answer tersely.")) // instructions too
    assert.ok(context.tools.some((t) => t.name === "echo")) // tools ride as the table, never as history
  } finally {
    await cleanup()
  }
})
